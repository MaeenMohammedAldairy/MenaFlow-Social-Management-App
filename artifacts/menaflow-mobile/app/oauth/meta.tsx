import { getGetSocialConnectionsQueryKey } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { CairoText as Text } from '@/components/CairoTypography';
import { LucideIcon as Icon } from '@/components/LucideIcon';
import { Page, Panel } from '@/components/Ui';
import { useColors } from '@/hooks/useColors';
import {
  META_OAUTH_RETURN_CONTEXT_KEY,
  metaOAuthErrorMessage,
} from '@/constants/meta-oauth';

export default function MetaOAuthResultScreen() {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { status, reason, detail } = useLocalSearchParams<{
    status?: string;
    reason?: string;
    detail?: string;
  }>();
  const connected =
    status === 'facebook_connected' || status === 'instagram_connected';
  const connectedInstagram = status === 'instagram_connected';

  useEffect(() => {
    if (connected) {
      void queryClient.invalidateQueries({
        queryKey: getGetSocialConnectionsQueryKey(),
      });
    }
  }, [connected, queryClient]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !status || !window.opener) {
      return;
    }
    window.opener.postMessage(
      { type: 'menaflow-meta-oauth', status, reason, detail },
      window.location.origin,
    );
    const closeTimer = window.setTimeout(() => window.close(), 500);
    return () => window.clearTimeout(closeTimer);
  }, [detail, reason, status]);

  return (
    <Page>
      <Panel style={styles.panel}>
        <Icon
          name={connected ? 'check-circle' : 'alert-circle'}
          size={42}
          color={connected ? colors.primary : colors.mutedForeground}
        />
        <Text style={[styles.title, { color: colors.foreground }]}>
          {connected
            ? connectedInstagram
              ? 'اكتمل ربط إنستغرام'
              : 'اكتمل ربط فيسبوك'
            : 'لم يكتمل ربط الحساب'}
        </Text>
        <Text style={[styles.body, { color: colors.mutedForeground }]}>
          {connected
            ? detail || 'يمكنك العودة إلى حساباتك لمراجعة حالة الاتصال.'
            : metaOAuthErrorMessage(reason, detail)}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            let returnContext: string | null = null;
            if (Platform.OS === 'web' && typeof window !== 'undefined') {
              try {
                returnContext = window.sessionStorage.getItem(
                  META_OAUTH_RETURN_CONTEXT_KEY,
                );
                window.sessionStorage.removeItem(META_OAUTH_RETURN_CONTEXT_KEY);
              } catch {
                // Sandboxed or private webviews may block sessionStorage access.
              }
            }
            router.replace(
              returnContext === 'publishing'
                ? '/(tabs)/more/accounts'
                : returnContext === 'sources'
                  ? '/(tabs)/more/sources'
                  : '/connect-accounts',
            );
          }}
          style={[styles.button, { backgroundColor: colors.primary }]}
        >
          <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
            العودة إلى حسابات التواصل
          </Text>
        </Pressable>
      </Panel>
    </Page>
  );
}

const styles = StyleSheet.create({
  panel: { alignItems: 'center', gap: 14, marginTop: 36 },
  title: { fontSize: 19, fontWeight: '800', textAlign: 'center' },
  body: { alignSelf: 'stretch', fontSize: 14, lineHeight: 22, textAlign: 'right' },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: 15, paddingVertical: 12, paddingHorizontal: 20 },
  buttonText: { fontSize: 14, fontWeight: '800' },
});
