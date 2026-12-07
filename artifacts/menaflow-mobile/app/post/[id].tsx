/**
 * `/post/[id]` — the full details of one post, reached from the content list.
 *
 * Same auth gating as the product workspace route: the screen reads the
 * workspace's post cache and publishing workflow, both of which expect a
 * resolved session.
 */
import React from "react";
import { useAuth } from "@clerk/expo";
import { PostDetailScreen } from "@/components/content/PostDetailScreen";
import { isLocalAuthDisabled } from "@/constants/auth";

export default function PostDetailRoute() {
  if (isLocalAuthDisabled) {
    return <PostDetailScreen userId={null} />;
  }
  return <AuthenticatedPostDetail />;
}

function AuthenticatedPostDetail() {
  const { userId } = useAuth();
  return <PostDetailScreen userId={userId ?? null} />;
}
