// Modified by RemoteCoding contributors. See NOTICE.
// Only the worker that executes requests needs desktop and thread services.
const { createNotificationsHandler } = require("./notifications-handler");
const { createBridgePackageVersionStatusReader } = require("./package-version-status");
const { createPushNotificationServiceClient } = require("./push-notification-service-client");
const { createPushNotificationTracker } = require("./push-notification-tracker");
const { createThreadRuntimeSettingsStore } = require("./thread-runtime-settings-store");
const { createThreadActivityStore } = require("./thread-activity-store");
const { createThreadListProvenanceEnricher } = require("./thread-list-provenance");
const { createWorktreeOriginEnricher } = require("./worktree-origin");
const { CodexDesktopRefresher } = require("./codex-desktop-refresher");
const { createThreadActivityProjector } = require("./thread-activity-projector");
const { createVoiceHandler } = require("./voice-handler");
const { buildCompleteThreadReadParams } = require("./desktop-ipc-shared");

function createExecutionServices({
  config, sessionId, notificationSecret, sendCodexRequest, sendApplicationResponse,
}) {
  const desktopRefresher = new CodexDesktopRefresher({
    // Opening a thread manually establishes its IPC subscription. Automatic
    // navigation and the legacy refresh workaround both require an opt-in.
    enabled: config.refreshEnabled || config.desktopAutoFollowEnabled === true,
    // With IPC live sync streaming content, deep-link refreshes are only needed
    // to navigate Desktop onto the phone-driven thread, not to reload content.
    navigationOnly: config.desktopIpcLiveSyncEnabled,
    debounceMs: config.refreshDebounceMs,
    refreshCommand: config.refreshCommand,
    bundleId: config.codexBundleId,
    appPath: config.codexAppPath,
  });
  const pushServiceClient = createPushNotificationServiceClient({
    baseUrl: config.pushServiceUrl,
    sessionId,
    notificationSecret,
  });
  const notificationsHandler = createNotificationsHandler({
    pushServiceClient,
  });
  const pushNotificationTracker = createPushNotificationTracker({
    sessionId,
    pushServiceClient,
    previewMaxChars: config.pushPreviewMaxChars,
    completionStatePath: config.pushCompletionStatePath,
    readThread: (threadId) => sendCodexRequest("thread/read", buildCompleteThreadReadParams(threadId)),
  });
  const readBridgePackageVersionStatus = createBridgePackageVersionStatusReader();

  const threadRuntimeSettingsStore = createThreadRuntimeSettingsStore({
    onChange(threadId, runtimeSettings) {
      sendApplicationResponse(JSON.stringify({
        method: "remodex/runtimeSettings/updated",
        params: { threadId, runtimeSettings },
      }));
    },
  });
  const threadListProvenanceEnricher = createThreadListProvenanceEnricher();
  const worktreeOriginEnricher = createWorktreeOriginEnricher();
  const legacyProjectCwdByThreadId = new Map();
  const activityProjector = createThreadActivityProjector();
  const activityStore = createThreadActivityStore({
    sendApplicationResponse,
    onEvict(threadId, source) {
      activityProjector.forget(threadId, source);
    },
  });
  const voiceHandler = createVoiceHandler({
    sendCodexRequest,
    logPrefix: "[remodex]",
  });
  return {
    desktopRefresher, pushServiceClient, notificationsHandler, pushNotificationTracker,
    readBridgePackageVersionStatus, threadRuntimeSettingsStore, threadListProvenanceEnricher,
    worktreeOriginEnricher, legacyProjectCwdByThreadId, activityProjector, activityStore, voiceHandler,
  };
}

module.exports = { createExecutionServices };
