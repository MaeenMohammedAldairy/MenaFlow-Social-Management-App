import { useApi } from "../lib/api";
import {
  formatNumber,
  formatPlan,
  formatSubscriptionStatus,
} from "../lib/format";
import type { OverviewResponse } from "../lib/types";
import {
  Badge,
  BarList,
  Card,
  StateNote,
  Stat,
  StatusBadgeList,
} from "../components/ui";

export function Overview({ token }: { token: string }) {
  const { data, error, loading } = useApi<OverviewResponse>(
    "/overview",
    token,
    30_000,
  );

  if (!data) {
    return <StateNote loading={loading} error={error} />;
  }

  const failedWhatsApp = data.autoReplies.whatsapp24h
    .filter((row) => row.status === "failed" || row.status === "unknown")
    .reduce((sum, row) => sum + row.total, 0);
  const failedMeta = data.autoReplies.meta24h
    .filter((row) => row.status === "failed" || row.status === "unknown")
    .reduce((sum, row) => sum + row.total, 0);
  const backlog = data.autoReplies.backlog.whatsapp + data.autoReplies.backlog.meta;

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="المساحات"
          value={formatNumber(data.workspaces.total)}
          hint={`+${formatNumber(data.workspaces.last30Days)} خلال 30 يومًا`}
        />
        <Stat
          label="توليدات الذكاء الاصطناعي (الفترة)"
          value={formatNumber(data.usage.aiGenerations)}
          hint="مجموع فترات الاستخدام الحالية لكل مساحة"
        />
        <Stat
          label="الردود الآلية المتعثرة (24 ساعة)"
          value={formatNumber(failedWhatsApp + failedMeta)}
          tone={failedWhatsApp + failedMeta > 0 ? "bad" : "good"}
          hint={`واتساب ${formatNumber(failedWhatsApp)} • ميتا ${formatNumber(failedMeta)}`}
        />
        <Stat
          label="طابور مستحق الآن"
          value={formatNumber(backlog)}
          tone={backlog > 0 ? "warn" : "good"}
          hint={backlog > 0 ? "يفترض ألا يبقى عمل مستحق" : "لا تراكم"}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="توزيع الخطط" hint="حسب حدود الاستخدام السارية، بما فيها التجارب">
          <BarList
            items={data.workspaces.byPlan.map((row) => ({
              label: formatPlan(row.planId),
              value: row.total,
            }))}
            emptyLabel="لا اشتراكات مسجّلة"
          />
        </Card>

        <Card title="حالة الاشتراكات">
          <BarList
            items={data.workspaces.byStatus.map((row) => ({
              label: formatSubscriptionStatus(row.status),
              value: row.total,
            }))}
            emptyLabel="لا اشتراكات مسجّلة"
          />
        </Card>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Card title="القنوات المتصلة">
          <dl className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <dt className="text-slate-400">واتساب</dt>
              <dd className="text-slate-200">
                {formatNumber(data.channels.whatsapp.total)} حساب
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-400">الرد الآلي مفعّل</dt>
              <dd className="text-slate-200">
                {formatNumber(data.channels.whatsapp.autoReplyEnabled)}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-400">صفحات ميتا</dt>
              <dd className="text-slate-200">
                {formatNumber(data.channels.meta.total)}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-400">توكنات منتهية</dt>
              <dd>
                {data.channels.meta.expiredTokens > 0 ? (
                  <Badge tone="bad">
                    {formatNumber(data.channels.meta.expiredTokens)}
                  </Badge>
                ) : (
                  <Badge tone="good">لا شيء</Badge>
                )}
              </dd>
            </div>
          </dl>
        </Card>

        <Card title="الوارد (24 ساعة)">
          <dl className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <dt className="text-slate-400">رسائل وتعليقات ميتا</dt>
              <dd className="text-slate-200">
                {formatNumber(data.inbox.metaItems24h)}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-400">رسائل واتساب واردة</dt>
              <dd className="text-slate-200">
                {formatNumber(data.inbox.whatsappInbound24h)}
              </dd>
            </div>
          </dl>
        </Card>

        <Card title="الطلبات">
          <dl className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <dt className="text-slate-400">إجمالي الطلبات</dt>
              <dd className="text-slate-200">
                {formatNumber(data.orders.total)}
              </dd>
            </div>
            <div className="flex items-center justify-between">
              <dt className="text-slate-400">آخر 30 يومًا</dt>
              <dd className="text-slate-200">
                {formatNumber(data.orders.last30Days)}
              </dd>
            </div>
          </dl>
        </Card>
      </div>

      <Card
        title="الردود الآلية (24 ساعة)"
        hint="حالات الطابور كما هي مسجّلة في قاعدة البيانات"
      >
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <p className="mb-3 text-xs text-slate-400">واتساب</p>
            <StatusBadgeList
              rows={data.autoReplies.whatsapp24h}
              emptyLabel="لا أحداث"
            />
          </div>
          <div>
            <p className="mb-3 text-xs text-slate-400">فيسبوك / إنستغرام</p>
            <StatusBadgeList
              rows={data.autoReplies.meta24h}
              emptyLabel="لا مهام"
            />
          </div>
        </div>
      </Card>

      {data.extractions || data.mediaDownloads ? (
        <Card
          title="استخراج المنتجات ووسائط واتساب (24 ساعة)"
          hint="مراقبة مهام الذكاء الاصطناعي وحصة الاستخدام وتنزيل الوسائط"
        >
          <div className="grid gap-5 md:grid-cols-2">
            {data.extractions ? (
              <dl className="space-y-3 text-sm">
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">مهام قيد المعالجة أو الانتظار</dt>
                  <dd className="text-slate-200">
                    {formatNumber(data.extractions.queued)}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">متوقّفة بسبب حصة الذكاء الاصطناعي</dt>
                  <dd>
                    <Badge
                      tone={data.extractions.quotaPaused > 0 ? "warn" : "good"}
                    >
                      {formatNumber(data.extractions.quotaPaused)}
                    </Badge>
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">استخراج فاشل (24 ساعة)</dt>
                  <dd>
                    <Badge
                      tone={data.extractions.failed24h > 0 ? "bad" : "good"}
                    >
                      {formatNumber(data.extractions.failed24h)}
                    </Badge>
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">استخراج مكتمل (24 ساعة)</dt>
                  <dd className="text-slate-200">
                    {formatNumber(data.extractions.completed24h)}
                  </dd>
                </div>
              </dl>
            ) : null}
            {data.mediaDownloads ? (
              <dl className="space-y-3 text-sm">
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">وسائط واتساب بانتظار التنزيل</dt>
                  <dd className="text-slate-200">
                    {formatNumber(data.mediaDownloads.pending)}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">وسائط فشل تنزيلها (24 ساعة)</dt>
                  <dd>
                    <Badge
                      tone={data.mediaDownloads.failed24h > 0 ? "bad" : "good"}
                    >
                      {formatNumber(data.mediaDownloads.failed24h)}
                    </Badge>
                  </dd>
                </div>
              </dl>
            ) : null}
          </div>
        </Card>
      ) : null}

      {data.push ? (
        <Card
          title="إشعارات الدفع وإيصالات Expo (24 ساعة)"
          hint="حالة الأجهزة المسجّلة وطابور الإرسال والتحقق من التسليم"
        >
          <div className="grid gap-5 md:grid-cols-2">
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">أجهزة مفعّلة</dt>
                <dd className="text-slate-200">
                  {formatNumber(data.push.activeTokens)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">إشعارات بانتظار الإرسال</dt>
                <dd className="text-slate-200">
                  {formatNumber(data.push.outboxQueued)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">فشل الإرسال (24 ساعة)</dt>
                <dd>
                  <Badge
                    tone={data.push.outboxFailed24h > 0 ? "bad" : "good"}
                  >
                    {formatNumber(data.push.outboxFailed24h)}
                  </Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">إرسال بحالة غير مؤكدة (24 ساعة)</dt>
                <dd>
                  <Badge
                    tone={data.push.outboxUnknown24h > 0 ? "warn" : "good"}
                  >
                    {formatNumber(data.push.outboxUnknown24h)}
                  </Badge>
                </dd>
              </div>
            </dl>
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">إيصالات Expo قيد الانتظار</dt>
                <dd className="text-slate-200">
                  {formatNumber(data.push.receiptsPending)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">أخطاء إيصالات Expo (24 ساعة)</dt>
                <dd>
                  <Badge
                    tone={data.push.receiptsError24h > 0 ? "bad" : "good"}
                  >
                    {formatNumber(data.push.receiptsError24h)}
                  </Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-slate-400">إيصالات منتهية الصلاحية (24 ساعة)</dt>
                <dd>
                  <Badge
                    tone={data.push.receiptsExpired24h > 0 ? "warn" : "good"}
                  >
                    {formatNumber(data.push.receiptsExpired24h)}
                  </Badge>
                </dd>
              </div>
            </dl>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
