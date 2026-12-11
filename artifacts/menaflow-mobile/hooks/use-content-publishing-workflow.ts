import { verifyFacebookPost } from "@workspace/api-client-react";
import { useState } from "react";
import { showAppNotice } from "@/components/AppFeedback";
import { displayPostTitle, publishReasonLabel } from "@/lib/content-utils";
import type { Channel, Post, PostStatus } from "@/context/StudioContext";

export type MetaChannel = Extract<Channel, "facebook" | "instagram">;
export type PublishOutcome = "success" | "partial" | "uncertain" | "failed";
export type PublishChannelResult = {
  channel: MetaChannel;
  status: string;
  url?: string | null;
  reason?: string;
};

// Session-scoped cache so verification feedback survives navigation away from
// the post details screen and back.
const verificationFeedbackCache = new Map<string, string>();

export function useContentPublishingWorkflow({
  autoPublish,
  autoPublishChannels,
  updatePostStatus,
  refreshPosts,
  publishPost,
  posts = [],
}: {
  autoPublish: boolean;
  autoPublishChannels: Channel[];
  updatePostStatus: (id: string, status: PostStatus) => Promise<void>;
  refreshPosts: () => Promise<void>;
  posts?: ReadonlyArray<Pick<Post, "id" | "status">>;
  publishPost: (
    id: string,
    channels?: Channel[],
    retryUncertain?: boolean,
  ) => Promise<{
    results: Record<
      string,
      {
        status: string;
        url?: string | null;
        reason?: string;
      }
    >;
    post: Pick<Post, "error">;
  }>;
}) {
  const [publishDialogPostId, setPublishDialogPostId] = useState<string | null>(
    null,
  );
  const [publishing, setPublishing] = useState(false);
  const [publishMessage, setPublishMessage] = useState<string | null>(null);
  const [publishOutcome, setPublishOutcome] = useState<PublishOutcome | null>(
    null,
  );
  const [publishChannelResults, setPublishChannelResults] = useState<
    PublishChannelResult[]
  >([]);
  const [selectedPublishChannels, setSelectedPublishChannels] = useState<
    MetaChannel[]
  >([]);
  const [retryChannels, setRetryChannels] = useState<MetaChannel[]>([]);
  /** true when the open dialog is re-sending channels that failed before */
  const [resumingPartial, setResumingPartial] = useState(false);
  const [retryConfirmationVisible, setRetryConfirmationVisible] =
    useState(false);
  const [verifyingPostId, setVerifyingPostId] = useState<string | null>(null);
  const [verificationFeedback, setVerificationFeedback] = useState<
    Record<string, string>
  >(() => Object.fromEntries(verificationFeedbackCache.entries()));

  const onPublish = async (post: Post) => {
    setPublishMessage(null);
    setPublishOutcome(null);
    setPublishChannelResults([]);
    const channelResults = post.publishResults ?? {};
    const metaChannels = post.channels.filter(
      (channel): channel is MetaChannel =>
        channel === "facebook" || channel === "instagram",
    );
    const isPublished = (channel: MetaChannel) => {
      const result = channelResults[channel];
      return (
        result !== null &&
        typeof result === "object" &&
        "status" in result &&
        result.status === "published"
      );
    };
    const hasPriorSuccess = metaChannels.some(isPublished);
    /**
     * A post that already reached one platform must never be sent to it again
     * (the API answers 409 and the user sees a dead button). Land on the
     * channels that still need work — and on a first run select everything.
     */
    const retryableChannels = metaChannels.filter((channel) => {
      if (isPublished(channel)) return false;
      if (!hasPriorSuccess) return true;
      const result = channelResults[channel];
      return (
        !result ||
        typeof result !== "object" ||
        !("status" in result) ||
        result.status === "failed" ||
        result.status === "unknown"
      );
    });
    setSelectedPublishChannels(retryableChannels);
    setResumingPartial(hasPriorSuccess);
    setRetryChannels([]);
    setRetryConfirmationVisible(false);
    setPublishDialogPostId(post.id);
  };

  const togglePublishChannel = (channel: MetaChannel) => {
    setSelectedPublishChannels((current) =>
      current.includes(channel)
        ? current.filter((selected) => selected !== channel)
        : [...current, channel],
    );
  };

  const onApprove = async (post: Post, options?: { silent?: boolean }) => {
    try {
      await updatePostStatus(post.id, "approved");
      await refreshPosts();
      // Batch approval reports one summary itself; per-card toasts would
      // otherwise queue up ten of them.
      if (!options?.silent) {
        showAppNotice({
          title: "تم اعتماد المنشور",
          message: autoPublish
            ? "تم اعتماد المنشور، وسيبدأ نشره على المنصات المختارة."
            : "حُفظ ضمن المنشورات المعتمدة، وسيُنشر عند تفعيل النشر التلقائي.",
          tone: "success",
        });
      }
      return true;
    } catch (error) {
      // `silent` suppresses success toasts only. A failure is the one message
      // the merchant must get: batch approval stops on it, so staying quiet
      // left the button with no effect and no explanation.
      showAppNotice({
        title: `تعذر اعتماد «${displayPostTitle(post)}»`,
        message:
          error instanceof Error && error.message
            ? error.message
            : "تحقق من النص والوسائط ثم أعد المحاولة.",
        tone: "error",
      });
      return false;
    }
  };

  const onVerifyFacebookStatus = async (postId: string) => {
    setVerifyingPostId(postId);
    verificationFeedbackCache.delete(postId);
    setVerificationFeedback((current) => ({ ...current, [postId]: "" }));
    try {
      const result = await verifyFacebookPost(postId);
      let refreshFailed = false;
      try {
        await refreshPosts();
      } catch {
        refreshFailed = true;
      }
      const message =
        result.status === "found"
          ? "تأكدنا أن المنشور موجود على فيسبوك. تم تحديث حالته دون إعادة نشره."
          : result.status === "not-found"
            ? "لم يُعثر على المنشور في سجلات فيسبوك بعد فحص موجز الصفحة. لم تتم إعادة إرساله؛ يمكنك اختيار إعادة المحاولة يدويًا."
            : (publishReasonLabel(result.reason) ??
              "تعذّر التحقق من فيسبوك. لم تتم إعادة إرسال المنشور. تحقق من اتصال Meta وصلاحيات الصفحة ثم أعد الفحص.");
      const feedback = refreshFailed ? `${message} تعذر تحديث القائمة؛ حدّثها يدويًا.` : message;
      verificationFeedbackCache.set(postId, feedback);
      setVerificationFeedback((current) => ({ ...current, [postId]: feedback }));
      // The post may disappear from a filtered list after its status changes.
      showAppNotice({ title: "التحقق من فيسبوك", message: feedback, tone: result.status === "found" ? "success" : "info" });
    } catch (error) {
      const message =
        error instanceof Error
          ? publishReasonLabel(error.message) ??
            "تعذّر التحقق من حالة المنشور على فيسبوك."
          : "تعذّر التحقق من حالة المنشور على فيسبوك.";
      verificationFeedbackCache.set(postId, message);
      setVerificationFeedback((current) => ({ ...current, [postId]: message }));
    } finally {
      setVerifyingPostId(null);
    }
  };

  const publishAndShowResult = async (
    postId: string,
    channels: MetaChannel[],
    retryUncertain = false,
  ) => {
    setPublishing(true);
    setPublishMessage(null);
    setPublishOutcome(null);
    setPublishChannelResults([]);
    setRetryChannels([]);
    setRetryConfirmationVisible(false);
    try {
      // The server only publishes approved/scheduled/failed posts. Tapping
      // "اعتماد ونشر" on a draft or review post runs the approval readiness
      // check first; if it fails, updatePostStatus throws and nothing is sent.
      const currentStatus = posts.find((post) => post.id === postId)?.status;
      if (currentStatus === "draft" || currentStatus === "review") {
        await updatePostStatus(postId, "approved");
      }
      const result = await publishPost(postId, channels, retryUncertain);
      const uncertainChannels = Object.entries(result.results)
        .filter(([, value]) => value.status === "unknown")
        .map(([platform]) => platform)
        .filter(
          (platform): platform is MetaChannel =>
            platform === "facebook" || platform === "instagram",
        );
      setRetryChannels(uncertainChannels);
      const results = Object.entries(result.results)
        .filter(
          ([platform]) => platform === "facebook" || platform === "instagram",
        )
        .map(([platform, value]) => ({
          channel: platform as MetaChannel,
          status: value.status,
          url: value.url,
          reason: value.reason,
        }));
      setPublishChannelResults(results);
      const channelResults = Object.values(result.results);
      const publishedCount = channelResults.filter(
        (value) => value.status === "published",
      ).length;
      setPublishOutcome(
        uncertainChannels.length > 0
          ? "uncertain"
          : channelResults.length > 0 &&
              publishedCount === channelResults.length
            ? "success"
            : publishedCount > 0
              ? "partial"
              : "failed",
      );
      setPublishMessage(
        results.length === 0
          ? (publishReasonLabel(result.post.error) ??
            "لم يُرجع الخادم تفاصيل عن نتيجة النشر.")
          : null,
      );
    } catch (error) {
      setPublishOutcome("failed");
      setPublishChannelResults([]);
      setPublishMessage(
        error instanceof Error
          ? publishReasonLabel(error.message) ??
            "تعذر النشر. تحقق من اتصال Meta وصلاحيات النشر."
          : "تعذر النشر. تحقق من اتصال Meta وصلاحيات النشر.",
      );
    } finally {
      setPublishing(false);
    }
  };

  return {
    publishDialogPostId,
    setPublishDialogPostId,
    publishing,
    publishMessage,
    setPublishMessage,
    publishOutcome,
    setPublishOutcome,
    publishChannelResults,
    setPublishChannelResults,
    selectedPublishChannels,
    setSelectedPublishChannels,
    resumingPartial,
    retryChannels,
    setRetryChannels,
    retryConfirmationVisible,
    setRetryConfirmationVisible,
    verifyingPostId,
    verificationFeedback,
    onPublish,
    togglePublishChannel,
    onApprove,
    onVerifyFacebookStatus,
    publishAndShowResult,
  };
}
