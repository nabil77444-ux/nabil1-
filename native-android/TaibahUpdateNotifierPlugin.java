package net.taibah.wireless;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * TaibahUpdateNotifierPlugin
 *
 * Production-grade Capacitor 7 Android native OTA plugin for TAIBAH NET:
 * 1. Requests Android 13+ POST_NOTIFICATIONS permission gently after first login.
 * 2. Persists `currentBuildNumber` & `versionJsonUrl` and schedules WorkManager checks.
 * 3. Handles `OPEN_UPDATE_DIALOG=true` when the user taps the system update notification.
 * 4. Native Java Streaming-to-Disk OTA Engine (`downloadAndApplyOta` / `cancelOtaDownload`):
 *    - Runs strictly on a background ExecutorService (ZERO JS fetch / ZERO Base64 / ZERO memory spikes).
 *    - Strict 12s connect/read timeouts + 10s 0-KB/s stall watchdog that disconnects hung sockets immediately.
 *    - Manual cross-domain redirect resolution up to 5 hops (301/302/303/307/308) with `Accept-Encoding: identity`.
 *    - 16KB buffered direct disk writes (`update_part.zip`) with automatic `Range: bytes=<downloaded>-` HTTP 206 resume (up to 2 retries per mirror) and automatic mirror failover.
 *    - Throttled 250ms progress events (`otaProgress`) carrying downloadedBytes, totalBytes, percent, speedKbps, mirrorIndex, mirrorCount, mirrorLabel, and status.
 *    - Pre-apply integrity verification via `new ZipFile(partFile)` (validates entries + `index.html` + Zip Slip protection) before extracting & activating via Capacitor Bridge `setServerBasePath`.
 */
@CapacitorPlugin(
        name = "TaibahUpdateNotifier",
        permissions = {
                @Permission(
                        alias = "notifications",
                        strings = { Manifest.permission.POST_NOTIFICATIONS }
                )
        }
)
public class TaibahUpdateNotifierPlugin extends Plugin {

    private static final String PERIODIC_WORK_NAME = "taibah_periodic_update_check";
    private static final String IMMEDIATE_WORK_NAME = "taibah_immediate_update_check";
    private static final String ORDERS_PERIODIC_WORK_NAME = "taibah_periodic_orders_check";

    public static final String OTA_PREFS_NAME = "taibah_ota_prefs";
    public static final String KEY_PREFS_ACTIVE_BUNDLE_PATH = "active_bundle_path";
    public static final String KEY_PREFS_ACTIVE_VERSION_CODE = "active_bundle_version_code";

    private static final String KEY_ACTIVE_OTA_PATH = "activeOtaBundlePath";
    private static final String KEY_ACTIVE_OTA_BUILD = "activeOtaBundleBuild";
    private static final String KEY_ACTIVE_OTA_VERSION = "activeOtaBundleVersion";
    private static final String KEY_ACTIVE_OTA_NATIVE_BUILD = "activeOtaNativeBuild";
    private static final String CAP_WEBVIEW_PREFS = "CapWebViewSettings";
    private static final String CAP_SERVER_BASE_PATH_KEY = "serverBasePath";

    private static final int CONNECT_TIMEOUT_MS = 12000;
    private static final int READ_TIMEOUT_MS = 12000;
    private static final long STALL_TIMEOUT_MS = 10000L;
    private static final long PROGRESS_INTERVAL_MS = 250L;
    private static final int MAX_REDIRECT_HOPS = 5;
    private static final int MAX_RESUMES_PER_MIRROR = 2;
    private static final int STREAM_BUFFER_BYTES = 64 * 1024; // 64KB high-speed direct disk streaming buffer

    private final ExecutorService downloadExecutor = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService watchdogExecutor = Executors.newSingleThreadScheduledExecutor();

    private final AtomicBoolean downloadInProgress = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private final AtomicReference<HttpURLConnection> activeConnection = new AtomicReference<>(null);

    @Override
    public void load() {
        super.load();
        restoreActiveOtaBundleOnBoot();
        scheduleStartupOtaCleanup();
        Context ctx = getContext();
        if (ctx != null) {
            TaibahOrdersCheckWorker.ensureOrdersNotificationChannel(ctx);
        }
        Activity activity = getActivity();
        if (activity != null) {
            captureUpdateIntent(activity.getIntent(), false);
            captureNotificationRouteIntent(activity.getIntent(), false);
        }
    }

    /**
     * Safely prunes inactive old OTA bundle folders and orphaned/corrupt .tmp/.part/.zip files
     * on startup in a background thread while strictly preserving the currently active OTA bundle.
     */
    private void scheduleStartupOtaCleanup() {
        final Context ctx = getContext();
        if (ctx == null) return;
        downloadExecutor.execute(() -> {
            if (downloadInProgress.get()) return;
            try {
                SharedPreferences prefs = ctx.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
                String activePath = prefs.getString(KEY_ACTIVE_OTA_PATH, "");
                String canonicalActive = "";
                if (activePath != null && !activePath.trim().isEmpty()) {
                    try {
                        canonicalActive = new File(activePath).getCanonicalPath();
                    } catch (Throwable ignored) {
                        canonicalActive = activePath;
                    }
                }

                // 1. Clean inactive folders & stray zip/tmp files inside filesDir/taibah_ota
                File otaRoot = new File(ctx.getFilesDir(), "taibah_ota");
                if (otaRoot.isDirectory()) {
                    File[] topChildren = otaRoot.listFiles();
                    if (topChildren != null) {
                        for (File child : topChildren) {
                            if (child == null) continue;
                            String name = child.getName();
                            if (child.isFile()) {
                                if (name.endsWith(".tmp") || name.endsWith(".part") || name.endsWith(".zip")) {
                                    deleteQuietly(child);
                                }
                            } else if (child.isDirectory()) {
                                // Handle nested bundles/ dir or direct bundle directories
                                if ("bundles".equals(name)) {
                                    File[] bundles = child.listFiles();
                                    if (bundles != null) {
                                        for (File b : bundles) {
                                            if (b == null) continue;
                                            String bCanon = b.getAbsolutePath();
                                            try { bCanon = b.getCanonicalPath(); } catch (Throwable ignored) {}
                                            boolean isActive = !canonicalActive.isEmpty()
                                                    && (canonicalActive.equals(bCanon) || canonicalActive.startsWith(bCanon + File.separator));
                                            if (!isActive) {
                                                deleteRecursive(b);
                                            }
                                        }
                                    }
                                } else {
                                    String cCanon = child.getAbsolutePath();
                                    try { cCanon = child.getCanonicalPath(); } catch (Throwable ignored) {}
                                    boolean isActive = !canonicalActive.isEmpty()
                                            && (canonicalActive.equals(cCanon) || canonicalActive.startsWith(cCanon + File.separator));
                                    if (!isActive) {
                                        deleteRecursive(child);
                                    }
                                }
                            }
                        }
                    }
                }

                // 2. Clean orphaned OTA temp files inside cacheDir/taibah_ota_cache
                File otaCache = new File(ctx.getCacheDir(), "taibah_ota_cache");
                if (otaCache.isDirectory()) {
                    File[] cached = otaCache.listFiles();
                    if (cached != null) {
                        for (File f : cached) {
                            if (f == null) continue;
                            String name = f.getName();
                            if (name.endsWith(".tmp") || name.endsWith(".part") || name.endsWith(".zip")) {
                                deleteQuietly(f);
                            }
                        }
                    }
                }
            } catch (Throwable ignored) {
                // Non-fatal background cache hygiene
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        cancelRequested.set(true);
        disconnectActiveConnection();
        try {
            downloadExecutor.shutdownNow();
            watchdogExecutor.shutdownNow();
        } catch (Throwable ignored) {
            // Non-fatal
        }
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        captureUpdateIntent(intent, true);
        captureNotificationRouteIntent(intent, true);
    }

    /**
     * Restores a verified native OTA bundle on cold start unless a newer APK was installed.
     */
    private void restoreActiveOtaBundleOnBoot() {
        try {
            Context ctx = getContext();
            if (ctx == null) return;
            SharedPreferences prefs = ctx.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
            String savedPath = prefs.getString(KEY_ACTIVE_OTA_PATH, "");
            int savedBundleBuild = prefs.getInt(KEY_ACTIVE_OTA_BUILD, 0);
            int savedNativeBuild = prefs.getInt(KEY_ACTIVE_OTA_NATIVE_BUILD, 0);
            int currentNativeBuild = UpdateCheckWorker.resolveBuildConfigBuildNumber();

            if (savedPath == null || savedPath.trim().isEmpty()) {
                return;
            }

            // If user installed a newer APK than when this OTA bundle was applied, revert cleanly to built-in assets
            if (currentNativeBuild > 0 && (currentNativeBuild > savedNativeBuild || currentNativeBuild > savedBundleBuild)) {
                clearPersistedOtaBundle(ctx, prefs);
                return;
            }

            File bundleDir = new File(savedPath);
            File indexFile = new File(bundleDir, "index.html");
            if (!bundleDir.isDirectory() || !indexFile.isFile() || indexFile.length() <= 0L) {
                clearPersistedOtaBundle(ctx, prefs);
                return;
            }

            Bridge b = getBridge();
            if (b != null) {
                String currentPath = b.getServerBasePath();
                if (!savedPath.equals(currentPath)) {
                    b.setServerBasePath(savedPath);
                }
            }
        } catch (Throwable ignored) {
            // Fall back safely to built-in APK assets
        }
    }

    private void clearPersistedOtaBundle(Context ctx, SharedPreferences prefs) {
        try {
            prefs.edit()
                    .remove(KEY_ACTIVE_OTA_PATH)
                    .remove(KEY_ACTIVE_OTA_BUILD)
                    .remove(KEY_ACTIVE_OTA_VERSION)
                    .remove(KEY_ACTIVE_OTA_NATIVE_BUILD)
                    .apply();
            SharedPreferences otaPrefs = ctx.getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE);
            otaPrefs.edit()
                    .remove(KEY_PREFS_ACTIVE_BUNDLE_PATH)
                    .remove(KEY_PREFS_ACTIVE_VERSION_CODE)
                    .apply();
            SharedPreferences capPrefs = ctx.getSharedPreferences(CAP_WEBVIEW_PREFS, Context.MODE_PRIVATE);
            if (capPrefs.contains(CAP_SERVER_BASE_PATH_KEY)) {
                capPrefs.edit().remove(CAP_SERVER_BASE_PATH_KEY).apply();
            }
        } catch (Throwable ignored) {
            // Non-fatal
        }
    }

    private void captureUpdateIntent(Intent intent, boolean emitEvent) {
        if (intent == null) return;
        boolean shouldOpen = intent.getBooleanExtra(UpdateCheckWorker.EXTRA_OPEN_UPDATE_DIALOG, false);
        if (!shouldOpen) return;

        // Clear extra so activity recreation does not re-trigger the dialog repeatedly
        intent.removeExtra(UpdateCheckWorker.EXTRA_OPEN_UPDATE_DIALOG);

        Context ctx = getContext();
        if (ctx != null) {
            SharedPreferences prefs = ctx.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putBoolean(UpdateCheckWorker.KEY_PENDING_OPEN_DIALOG, true).apply();
        }

        if (emitEvent) {
            JSObject payload = new JSObject();
            payload.put("openUpdateDialog", true);
            notifyListeners("openUpdateDialog", payload, true);
        }
    }

    private void captureNotificationRouteIntent(Intent intent, boolean emitEvent) {
        if (intent == null) return;
        String route = intent.getStringExtra(TaibahOrdersCheckWorker.EXTRA_NOTIFICATION_ROUTE);
        if (route == null || route.trim().isEmpty()) return;
        String cleanRoute = route.trim();
        intent.removeExtra(TaibahOrdersCheckWorker.EXTRA_NOTIFICATION_ROUTE);

        Context ctx = getContext();
        if (ctx != null) {
            SharedPreferences prefs = ctx.getSharedPreferences(TaibahOrdersCheckWorker.ORDERS_PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().putString(TaibahOrdersCheckWorker.KEY_PENDING_ROUTE, cleanRoute).apply();
        }

        if (emitEvent) {
            JSObject payload = new JSObject();
            payload.put("route", cleanRoute);
            notifyListeners("openNotificationRoute", payload, true);
        }
    }

    @PluginMethod
    public void getBuildConfig(PluginCall call) {
        JSObject out = new JSObject();
        out.put("githubRepo", UpdateCheckWorker.resolveBuildConfigRepo());
        out.put("appBuildNumber", UpdateCheckWorker.resolveBuildConfigBuildNumber());
        out.put("versionJsonUrl", UpdateCheckWorker.resolveDefaultVersionUrl());
        call.resolve(out);
    }

    @PluginMethod
    public void configure(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx == null) {
                call.resolve(new JSObject().put("scheduled", false));
                return;
            }

            int currentBuild = call.getInt("currentBuildNumber", 0);
            int nativeBuild = UpdateCheckWorker.resolveBuildConfigBuildNumber();
            if (nativeBuild > currentBuild) {
                currentBuild = nativeBuild;
            }

            String versionUrl = call.getString("versionJsonUrl", "");
            if (versionUrl == null || versionUrl.trim().isEmpty()) {
                versionUrl = UpdateCheckWorker.resolveDefaultVersionUrl();
            }
            boolean triggerImmediate = Boolean.TRUE.equals(call.getBoolean("checkNow", false));

            SharedPreferences prefs = ctx.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
            SharedPreferences.Editor editor = prefs.edit();
            if (currentBuild > 0) {
                editor.putInt(UpdateCheckWorker.KEY_CURRENT_BUILD, currentBuild);
                int lastNotified = prefs.getInt(UpdateCheckWorker.KEY_LAST_NOTIFIED_BUILD, 0);
                if (currentBuild >= lastNotified) {
                    clearNotificationInternal(ctx);
                }
            }
            if (versionUrl != null && !versionUrl.trim().isEmpty()) {
                editor.putString(UpdateCheckWorker.KEY_VERSION_URL, versionUrl.trim());
            }
            editor.apply();

            Constraints constraints = new Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build();

            PeriodicWorkRequest periodicRequest = new PeriodicWorkRequest.Builder(
                    UpdateCheckWorker.class,
                    2,
                    TimeUnit.HOURS
            )
                    .setConstraints(constraints)
                    .build();

            WorkManager wm = WorkManager.getInstance(ctx);
            wm.enqueueUniquePeriodicWork(
                    PERIODIC_WORK_NAME,
                    ExistingPeriodicWorkPolicy.KEEP,
                    periodicRequest
            );

            if (triggerImmediate && versionUrl != null && !versionUrl.trim().isEmpty()) {
                OneTimeWorkRequest immediateRequest = new OneTimeWorkRequest.Builder(UpdateCheckWorker.class)
                        .setConstraints(constraints)
                        .build();
                wm.enqueueUniqueWork(
                        IMMEDIATE_WORK_NAME,
                        ExistingWorkPolicy.REPLACE,
                        immediateRequest
                );
            }

            JSObject out = new JSObject();
            out.put("scheduled", true);
            out.put("githubRepo", UpdateCheckWorker.resolveBuildConfigRepo());
            call.resolve(out);
        } catch (Throwable t) {
            JSObject out = new JSObject();
            out.put("scheduled", false);
            out.put("error", t.getMessage());
            call.resolve(out);
        }
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            JSObject out = new JSObject();
            out.put("granted", true);
            call.resolve(out);
            return;
        }

        Context ctx = getContext();
        if (ctx != null && ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) {
            JSObject out = new JSObject();
            out.put("granted", true);
            call.resolve(out);
            return;
        }

        try {
            requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
        } catch (Throwable t) {
            JSObject out = new JSObject();
            out.put("granted", false);
            call.resolve(out);
        }
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        boolean granted = getPermissionState("notifications") == PermissionState.GRANTED;
        Context ctx = getContext();
        boolean enabled = ctx != null && NotificationManagerCompat.from(ctx).areNotificationsEnabled();
        JSObject out = new JSObject();
        out.put("granted", granted);
        out.put("notificationsEnabled", enabled);
        call.resolve(out);
    }

    @PluginMethod
    public void checkNotificationPermission(PluginCall call) {
        Context ctx = getContext();
        boolean granted = true;
        boolean enabled = true;
        if (ctx != null) {
            enabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                granted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                        == PackageManager.PERMISSION_GRANTED;
            }
        }
        JSObject out = new JSObject();
        out.put("granted", granted && enabled);
        out.put("runtimeGranted", granted);
        out.put("notificationsEnabled", enabled);
        out.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(out);
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx == null) {
                call.resolve(new JSObject().put("opened", false));
                return;
            }
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.fromParts("package", ctx.getPackageName(), null));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve(new JSObject().put("opened", true));
        } catch (Throwable t) {
            JSObject out = new JSObject();
            out.put("opened", false);
            out.put("error", t.getMessage());
            call.resolve(out);
        }
    }

    @PluginMethod
    public void showOrderNotification(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.resolve(new JSObject().put("shown", false).put("permissionGranted", false));
            return;
        }
        String eventId = call.getString("id", "order_" + System.currentTimeMillis());
        String title = call.getString("title", "إشعار جديد — طيبة نت");
        String body = call.getString("body", "");
        String route = call.getString("route", "notifications");

        boolean permGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
                || ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
        boolean enabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled();

        boolean shown = false;
        if (permGranted && enabled) {
            shown = TaibahOrdersCheckWorker.showSystemOrderNotification(
                    ctx,
                    eventId != null ? eventId : "order_" + System.currentTimeMillis(),
                    title != null ? title : "إشعار جديد — طيبة نت",
                    body != null ? body : "",
                    route != null ? route : "notifications"
            );
        }

        JSObject out = new JSObject();
        out.put("shown", shown);
        out.put("permissionGranted", permGranted && enabled);
        call.resolve(out);
    }

    @PluginMethod
    public void checkPendingRouteIntent(PluginCall call) {
        String pendingRoute = "";
        try {
            Activity activity = getActivity();
            if (activity != null) {
                captureNotificationRouteIntent(activity.getIntent(), false);
            }
            Context ctx = getContext();
            if (ctx != null) {
                SharedPreferences prefs = ctx.getSharedPreferences(TaibahOrdersCheckWorker.ORDERS_PREFS_NAME, Context.MODE_PRIVATE);
                pendingRoute = prefs.getString(TaibahOrdersCheckWorker.KEY_PENDING_ROUTE, "");
                if (pendingRoute != null && !pendingRoute.isEmpty()) {
                    prefs.edit().remove(TaibahOrdersCheckWorker.KEY_PENDING_ROUTE).apply();
                }
            }
        } catch (Throwable ignored) {
            pendingRoute = "";
        }
        JSObject out = new JSObject();
        out.put("route", pendingRoute != null ? pendingRoute : "");
        call.resolve(out);
    }

    @PluginMethod
    public void configureOrdersBackgroundCheck(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx == null) {
                call.resolve(new JSObject().put("scheduled", false));
                return;
            }
            TaibahOrdersCheckWorker.ensureOrdersNotificationChannel(ctx);

            String uid = call.getString("uid", "");
            String role = call.getString("role", "");
            String projectId = call.getString("projectId", "");
            String databaseId = call.getString("databaseId", "(default)");
            String apiKey = call.getString("apiKey", "");
            String refreshToken = call.getString("refreshToken", "");
            String idToken = call.getString("idToken", "");

            SharedPreferences prefs = ctx.getSharedPreferences(TaibahOrdersCheckWorker.ORDERS_PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                    .putString(TaibahOrdersCheckWorker.KEY_BG_UID, uid != null ? uid.trim() : "")
                    .putString(TaibahOrdersCheckWorker.KEY_BG_ROLE, role != null ? role.trim() : "")
                    .putString(TaibahOrdersCheckWorker.KEY_BG_PROJECT_ID, projectId != null ? projectId.trim() : "")
                    .putString(TaibahOrdersCheckWorker.KEY_BG_DATABASE_ID, databaseId != null && !databaseId.trim().isEmpty() ? databaseId.trim() : "(default)")
                    .putString(TaibahOrdersCheckWorker.KEY_BG_API_KEY, apiKey != null ? apiKey.trim() : "")
                    .putString(TaibahOrdersCheckWorker.KEY_BG_REFRESH_TOKEN, refreshToken != null ? refreshToken.trim() : "")
                    .putString(TaibahOrdersCheckWorker.KEY_BG_ID_TOKEN, idToken != null ? idToken.trim() : "")
                    .apply();

            // Seed known event IDs from foreground so background worker doesn't repeat them
            JSArray seedIds = call.getArray("seedEventIds");
            if (seedIds != null && seedIds.length() > 0) {
                java.util.Set<String> existingSet = TaibahOrdersCheckWorker.loadNotifiedIds(prefs);
                for (int i = 0; i < seedIds.length(); i++) {
                    String s = seedIds.optString(i, "");
                    if (!s.isEmpty()) existingSet.add(s);
                }
                TaibahOrdersCheckWorker.saveNotifiedIds(prefs, existingSet);
            }

            Constraints constraints = new Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build();

            PeriodicWorkRequest periodicOrders = new PeriodicWorkRequest.Builder(
                    TaibahOrdersCheckWorker.class,
                    15,
                    TimeUnit.MINUTES
            )
                    .setConstraints(constraints)
                    .build();

            WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(
                    ORDERS_PERIODIC_WORK_NAME,
                    ExistingPeriodicWorkPolicy.UPDATE,
                    periodicOrders
            );

            call.resolve(new JSObject().put("scheduled", true));
        } catch (Throwable t) {
            JSObject out = new JSObject();
            out.put("scheduled", false);
            out.put("error", t.getMessage());
            call.resolve(out);
        }
    }

    @PluginMethod
    public void clearOrdersBackgroundCheck(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx != null) {
                WorkManager.getInstance(ctx).cancelUniqueWork(ORDERS_PERIODIC_WORK_NAME);
                SharedPreferences prefs = ctx.getSharedPreferences(TaibahOrdersCheckWorker.ORDERS_PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit()
                        .remove(TaibahOrdersCheckWorker.KEY_BG_UID)
                        .remove(TaibahOrdersCheckWorker.KEY_BG_ROLE)
                        .remove(TaibahOrdersCheckWorker.KEY_BG_REFRESH_TOKEN)
                        .remove(TaibahOrdersCheckWorker.KEY_BG_ID_TOKEN)
                        .apply();
            }
            call.resolve(new JSObject().put("cleared", true));
        } catch (Throwable ignored) {
            call.resolve(new JSObject().put("cleared", false));
        }
    }

    @PluginMethod
    public void checkPendingUpdateIntent(PluginCall call) {
        boolean openDialog = false;
        try {
            Activity activity = getActivity();
            if (activity != null) {
                captureUpdateIntent(activity.getIntent(), false);
            }
            Context ctx = getContext();
            if (ctx != null) {
                SharedPreferences prefs = ctx.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
                openDialog = prefs.getBoolean(UpdateCheckWorker.KEY_PENDING_OPEN_DIALOG, false);
                if (openDialog) {
                    prefs.edit().putBoolean(UpdateCheckWorker.KEY_PENDING_OPEN_DIALOG, false).apply();
                }
            }
        } catch (Throwable ignored) {
            openDialog = false;
        }

        JSObject out = new JSObject();
        out.put("openUpdateDialog", openDialog);
        call.resolve(out);
    }

    @PluginMethod
    public void clearUpdateNotification(PluginCall call) {
        try {
            Context ctx = getContext();
            if (ctx != null) {
                int appliedBuild = call.getInt("buildNumber", 0);
                SharedPreferences prefs = ctx.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
                SharedPreferences.Editor editor = prefs.edit();
                if (appliedBuild > 0) {
                    editor.putInt(UpdateCheckWorker.KEY_CURRENT_BUILD, appliedBuild);
                    editor.putInt(UpdateCheckWorker.KEY_LAST_NOTIFIED_BUILD, appliedBuild);
                }
                editor.putBoolean(UpdateCheckWorker.KEY_PENDING_OPEN_DIALOG, false);
                editor.apply();
                clearNotificationInternal(ctx);
            }
            call.resolve(new JSObject().put("cleared", true));
        } catch (Throwable ignored) {
            call.resolve(new JSObject().put("cleared", false));
        }
    }

    /**
     * Immediately aborts any running native OTA download socket and cleans temporary bytes.
     */
    @PluginMethod
    public void cancelOtaDownload(PluginCall call) {
        cancelRequested.set(true);
        disconnectActiveConnection();
        JSObject out = new JSObject();
        out.put("cancelled", true);
        call.resolve(out);
    }

    /**
     * Ultra-fast native Java streaming-to-disk OTA downloader & activator:
     * - Streams directly to disk in 16KB chunks on a background ExecutorService
     * - Strict 12s connect/read timeouts + 10s 0-KB/s stall watchdog
     * - Manual redirect following up to 5 hops across domains
     * - Automatic HTTP 206 Range resume (up to 2 retries per mirror) + automatic mirror failover
     * - Verifies ZIP structure & `index.html` via `new ZipFile(partFile)` before extracting & activating
     */
    @PluginMethod
    public void downloadAndApplyOta(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            JSObject out = new JSObject();
            out.put("applied", false);
            out.put("error", "تعذر الوصول إلى نظام ملفات الهاتف.");
            call.resolve(out);
            return;
        }

        List<String> mirrors = new ArrayList<>();
        try {
            JSArray arr = call.getArray("urls");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    String u = arr.optString(i, "").trim();
                    if ((u.startsWith("https://") || u.startsWith("http://")) && !mirrors.contains(u)) {
                        mirrors.add(u);
                    }
                }
            }
        } catch (Throwable ignored) {
            // Fall back to single url field below
        }

        String singleUrl = call.getString("url", "");
        if (singleUrl != null) {
            String trimmed = singleUrl.trim();
            if ((trimmed.startsWith("https://") || trimmed.startsWith("http://")) && !mirrors.contains(trimmed)) {
                mirrors.add(trimmed);
            }
        }

        if (mirrors.isEmpty()) {
            JSObject out = new JSObject();
            out.put("applied", false);
            out.put("error", "لا توجد روابط مرايا صالحة لتحميل حزمة التحديث.");
            call.resolve(out);
            return;
        }

        if (!downloadInProgress.compareAndSet(false, true)) {
            JSObject out = new JSObject();
            out.put("applied", false);
            out.put("error", "يوجد تحميل تحديث جارٍ حالياً بالفعل.");
            call.resolve(out);
            return;
        }

        cancelRequested.set(false);
        final String targetVersion = call.getString("version", "").trim();
        final int targetBuild = call.getInt("buildNumber", 0);
        final long expectedBytes = call.getLong("expectedBytes", 0L);

        downloadExecutor.execute(() -> {
            File workDir = new File(ctx.getCacheDir(), "taibah_ota_tmp");
            if (!workDir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                workDir.mkdirs();
            }
            File partFile = new File(workDir, "update_part.zip");
            String lastErrorReason = "تعذر الاتصال بجميع سيرفرات التحديث.";

            try {
                int mirrorCount = mirrors.size();
                boolean downloadedOk = false;
                int succeededMirrorIndex = 0;

                for (int mIdx = 0; mIdx < mirrorCount; mIdx++) {
                    if (cancelRequested.get()) {
                        break;
                    }

                    // Always reset partial file when switching to a different mirror
                    deleteQuietly(partFile);

                    String mirrorUrl = mirrors.get(mIdx);
                    int displayMirrorNum = mIdx + 1;
                    String mirrorLabel = detectMirrorLabel(mirrorUrl, displayMirrorNum);

                    emitProgress(0L, expectedBytes, 0, 0.0, displayMirrorNum, mirrorCount, mirrorLabel, "downloading");

                    for (int attempt = 0; attempt <= MAX_RESUMES_PER_MIRROR; attempt++) {
                        if (cancelRequested.get()) {
                            break;
                        }
                        try {
                            long existing = partFile.isFile() ? partFile.length() : 0L;
                            downloadMirrorStream(
                                    mirrorUrl,
                                    partFile,
                                    existing,
                                    expectedBytes,
                                    displayMirrorNum,
                                    mirrorCount,
                                    mirrorLabel
                            );

                            if (cancelRequested.get()) {
                                break;
                            }

                            // Verify ZIP integrity immediately before declaring success
                            emitProgress(partFile.length(), partFile.length(), 96, 0.0, displayMirrorNum, mirrorCount, mirrorLabel, "verifying");
                            verifyZipIntegrity(partFile);

                            downloadedOk = true;
                            succeededMirrorIndex = displayMirrorNum;
                            break;
                        } catch (CancelledException ce) {
                            cancelRequested.set(true);
                            break;
                        } catch (Throwable mirrorErr) {
                            String msg = mirrorErr.getMessage();
                            if (msg == null || msg.trim().isEmpty()) {
                                msg = mirrorErr.getClass().getSimpleName();
                            }
                            lastErrorReason = mirrorLabel + ": " + msg;
                            // If verification failed (corrupt ZIP), don't resume broken bytes — switch mirror
                            if (mirrorErr instanceof CorruptZipException) {
                                deleteQuietly(partFile);
                                break;
                            }
                            // Otherwise loop will automatically resume from partFile.length() via Range header
                        }
                    }

                    if (downloadedOk || cancelRequested.get()) {
                        break;
                    }
                }

                if (cancelRequested.get()) {
                    deleteQuietly(partFile);
                    JSObject out = new JSObject();
                    out.put("applied", false);
                    out.put("cancelled", true);
                    out.put("error", "تم إلغاء تحميل التحديث.");
                    call.resolve(out);
                    return;
                }

                if (!downloadedOk) {
                    deleteQuietly(partFile);
                    JSObject out = new JSObject();
                    out.put("applied", false);
                    out.put("cancelled", false);
                    out.put("error", "فشلت جميع سيرفرات التحديث (" + lastErrorReason + ") — يرجى المحاولة مجدداً.");
                    call.resolve(out);
                    return;
                }

                // Extract verified ZIP safely into persistent versioned directory
                String label = detectMirrorLabel(mirrors.get(Math.max(0, succeededMirrorIndex - 1)), succeededMirrorIndex);
                emitProgress(partFile.length(), partFile.length(), 98, 0.0, succeededMirrorIndex, mirrorCount, label, "extracting");

                File bundlesRoot = new File(ctx.getFilesDir(), "taibah_ota");
                if (!bundlesRoot.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    bundlesRoot.mkdirs();
                }

                String dirName = "b_" + (targetBuild > 0 ? targetBuild : System.currentTimeMillis());
                File extractDir = new File(bundlesRoot, dirName);
                if (extractDir.exists()) {
                    deleteRecursive(extractDir);
                }
                File bundleRoot = extractVerifiedZip(partFile, extractDir);

                // Clean up temporary archive after successful extraction
                deleteQuietly(partFile);

                // Persist active OTA bundle metadata for MainActivity startup restoration + Capacitor serverBasePath
                int currentApkVersionCode = resolveApkVersionCode();
                SharedPreferences otaPrefs = ctx.getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE);
                otaPrefs.edit()
                        .putString(KEY_PREFS_ACTIVE_BUNDLE_PATH, bundleRoot.getAbsolutePath())
                        .putInt(KEY_PREFS_ACTIVE_VERSION_CODE, currentApkVersionCode)
                        .apply();

                SharedPreferences prefs = ctx.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
                SharedPreferences.Editor editor = prefs.edit();
                editor.putString(KEY_ACTIVE_OTA_PATH, bundleRoot.getAbsolutePath());
                editor.putInt(KEY_ACTIVE_OTA_BUILD, targetBuild);
                editor.putString(KEY_ACTIVE_OTA_VERSION, targetVersion);
                editor.putInt(KEY_ACTIVE_OTA_NATIVE_BUILD, UpdateCheckWorker.resolveBuildConfigBuildNumber());
                if (targetBuild > 0) {
                    editor.putInt(UpdateCheckWorker.KEY_CURRENT_BUILD, targetBuild);
                    editor.putInt(UpdateCheckWorker.KEY_LAST_NOTIFIED_BUILD, targetBuild);
                }
                editor.putBoolean(UpdateCheckWorker.KEY_PENDING_OPEN_DIALOG, false);
                editor.apply();

                SharedPreferences capPrefs = ctx.getSharedPreferences(CAP_WEBVIEW_PREFS, Context.MODE_PRIVATE);
                capPrefs.edit().putString(CAP_SERVER_BASE_PATH_KEY, bundleRoot.getAbsolutePath()).apply();

                clearNotificationInternal(ctx);
                pruneOldBundles(bundlesRoot, extractDir.getName());

                emitProgress(100L, 100L, 100, 0.0, succeededMirrorIndex, mirrorCount, label, "applying");

                // Resolve JS call FIRST, then seamlessly switch WebView base path on the UI thread
                JSObject out = new JSObject();
                out.put("applied", true);
                out.put("version", targetVersion);
                out.put("buildNumber", targetBuild);
                out.put("mirrorIndex", succeededMirrorIndex);
                call.resolve(out);

                final String finalBundlePath = bundleRoot.getAbsolutePath();
                Activity activity = getActivity();
                Bridge b = getBridge();
                if (activity != null && b != null) {
                    activity.runOnUiThread(() -> {
                        try {
                            b.setServerBasePath(finalBundlePath);
                            if (b.getWebView() != null) {
                                b.getWebView().post(() -> {
                                    try {
                                        b.getWebView().loadUrl(b.getAppUrl());
                                        b.getWebView().clearHistory();
                                    } catch (Throwable ignored) {
                                        // Non-fatal
                                    }
                                });
                            }
                        } catch (Throwable ignored) {
                            // Will automatically activate on next app launch via CapWebViewSettings
                        }
                    });
                }
            } catch (Throwable t) {
                deleteQuietly(partFile);
                JSObject out = new JSObject();
                out.put("applied", false);
                out.put("cancelled", cancelRequested.get());
                out.put("error", t.getMessage() != null ? t.getMessage() : "تعذر تثبيت حزمة التحديث.");
                call.resolve(out);
            } finally {
                disconnectActiveConnection();
                downloadInProgress.set(false);
            }
        });
    }

    /**
     * Smart Differential OTA Downloader:
     * Clones the currently active OTA bundle, downloads ONLY the changed files listed in `files`,
     * verifies each file's SHA-256 digest, removes stale deleted files, and switches `setServerBasePath` atomically.
     * If no active base bundle exists or any file fails across all mirrors, resolves `{ applied: false, fallbackRequired: true }`
     * so JS seamlessly falls back to full `update.zip`.
     */
    @PluginMethod
    public void downloadAndApplyDeltaOta(PluginCall call) {
        final Context ctx = getContext();
        if (ctx == null) {
            JSObject out = new JSObject();
            out.put("applied", false);
            out.put("fallbackRequired", true);
            call.resolve(out);
            return;
        }

        SharedPreferences otaPrefsCheck = ctx.getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE);
        String activeBasePath = otaPrefsCheck.getString(KEY_PREFS_ACTIVE_BUNDLE_PATH, "");
        if (activeBasePath == null || activeBasePath.trim().isEmpty()) {
            SharedPreferences workerPrefs = ctx.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
            activeBasePath = workerPrefs.getString(KEY_ACTIVE_OTA_PATH, "");
        }
        final File currentBundleDir = (activeBasePath != null && !activeBasePath.trim().isEmpty())
                ? new File(activeBasePath)
                : null;
        if (currentBundleDir == null || !currentBundleDir.isDirectory() || !new File(currentBundleDir, "index.html").isFile()) {
            JSObject out = new JSObject();
            out.put("applied", false);
            out.put("fallbackRequired", true);
            call.resolve(out);
            return;
        }

        final List<String> baseUrls = new ArrayList<>();
        JSArray baseUrlsArr = call.getArray("baseUrls");
        if (baseUrlsArr != null) {
            for (int i = 0; i < baseUrlsArr.length(); i++) {
                try {
                    String u = baseUrlsArr.getString(i);
                    if (u != null) {
                        u = u.trim();
                        if (u.startsWith("http://") || u.startsWith("https://")) {
                            while (u.endsWith("/")) u = u.substring(0, u.length() - 1);
                            baseUrls.add(u);
                        }
                    }
                } catch (Throwable ignored) {
                    // skip invalid mirror entry
                }
            }
        }
        final JSArray filesArr = call.getArray("files");
        if (baseUrls.isEmpty() || filesArr == null || filesArr.length() == 0) {
            JSObject out = new JSObject();
            out.put("applied", false);
            out.put("fallbackRequired", true);
            call.resolve(out);
            return;
        }

        if (!downloadInProgress.compareAndSet(false, true)) {
            JSObject out = new JSObject();
            out.put("applied", false);
            out.put("error", "يوجد تحميل تحديث جارٍ حالياً بالفعل.");
            call.resolve(out);
            return;
        }

        cancelRequested.set(false);
        final String targetVersion = call.getString("version", "").trim();
        final int targetBuild = call.getInt("buildNumber", 0);
        final long totalExpectedBytes = Math.max(1L, call.getLong("totalBytes", 1L));
        final JSArray deletedArr = call.getArray("deletedPaths");

        downloadExecutor.execute(() -> {
            File bundlesRoot = new File(ctx.getFilesDir(), "taibah_ota");
            if (!bundlesRoot.exists()) {
                //noinspection ResultOfMethodCallIgnored
                bundlesRoot.mkdirs();
            }
            String dirName = "b_" + (targetBuild > 0 ? targetBuild : System.currentTimeMillis());
            File stageDir = new File(bundlesRoot, dirName + "_delta_tmp");
            File finalDir = new File(bundlesRoot, dirName);

            try {
                if (stageDir.exists()) deleteRecursive(stageDir);
                copyDirectoryRecursive(currentBundleDir, stageDir);

                // Remove obsolete files from previous release
                if (deletedArr != null) {
                    String canonicalStage = stageDir.getCanonicalPath() + File.separator;
                    for (int i = 0; i < deletedArr.length(); i++) {
                        try {
                            String rel = deletedArr.getString(i);
                            if (rel == null || rel.contains("..")) continue;
                            File victim = new File(stageDir, rel);
                            if (victim.getCanonicalPath().startsWith(canonicalStage) && victim.isFile()) {
                                deleteQuietly(victim);
                            }
                        } catch (Throwable ignored) {
                            // Non-fatal delete skip
                        }
                    }
                }

                long downloadedTotal = 0L;
                int mirrorCount = baseUrls.size();
                String canonicalStage = stageDir.getCanonicalPath() + File.separator;

                for (int i = 0; i < filesArr.length(); i++) {
                    if (cancelRequested.get()) {
                        throw new CancelledException();
                    }
                    org.json.JSONObject entry = filesArr.getJSONObject(i);
                    String relPath = entry.optString("path", "").trim();
                    String expectedSha = entry.optString("sha256", "").trim().toLowerCase(Locale.US);
                    if (relPath.isEmpty() || relPath.contains("..") || relPath.startsWith("/")) {
                        throw new IOException("مسار ملف غير آمن في التحديث التفاضلي.");
                    }

                    File outFile = new File(stageDir, relPath);
                    if (!outFile.getCanonicalPath().startsWith(canonicalStage)) {
                        throw new IOException("مسار ملف خارج نطاق الحزمة.");
                    }
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        parent.mkdirs();
                    }

                    boolean fileOk = false;
                    for (int mIdx = 0; mIdx < mirrorCount; mIdx++) {
                        if (cancelRequested.get()) throw new CancelledException();
                        String fileUrl = baseUrls.get(mIdx) + "/" + relPath + "?v=" + targetBuild;
                        String label = detectMirrorLabel(fileUrl, mIdx + 1);
                        try {
                            long got = downloadSingleFileWithVerify(fileUrl, outFile, expectedSha);
                            downloadedTotal += got;
                            int pct = Math.min(96, Math.max(1, (int) Math.round((downloadedTotal * 94.0) / totalExpectedBytes)));
                            emitProgress(downloadedTotal, Math.max(downloadedTotal, totalExpectedBytes), pct, 0.0, mIdx + 1, mirrorCount, label, "downloading");
                            fileOk = true;
                            break;
                        } catch (Throwable ignored) {
                            // Try next mirror
                        }
                    }

                    if (!fileOk) {
                        throw new IOException("تعذر تنزيل الملف المحدث: " + relPath);
                    }
                }

                if (!new File(stageDir, "index.html").isFile()) {
                    throw new IOException("ملف index.html مفقود بعد التحديث التفاضلي.");
                }

                emitProgress(totalExpectedBytes, totalExpectedBytes, 98, 0.0, 1, mirrorCount, "jsDelivr CDN السريع", "applying");

                if (finalDir.exists()) deleteRecursive(finalDir);
                if (!stageDir.renameTo(finalDir)) {
                    copyDirectoryRecursive(stageDir, finalDir);
                    deleteRecursive(stageDir);
                }

                int currentApkVersionCode = resolveApkVersionCode();
                SharedPreferences otaPrefs = ctx.getSharedPreferences(OTA_PREFS_NAME, Context.MODE_PRIVATE);
                otaPrefs.edit()
                        .putString(KEY_PREFS_ACTIVE_BUNDLE_PATH, finalDir.getAbsolutePath())
                        .putInt(KEY_PREFS_ACTIVE_VERSION_CODE, currentApkVersionCode)
                        .apply();

                SharedPreferences prefs = ctx.getSharedPreferences(UpdateCheckWorker.PREFS_NAME, Context.MODE_PRIVATE);
                SharedPreferences.Editor editor = prefs.edit();
                editor.putString(KEY_ACTIVE_OTA_PATH, finalDir.getAbsolutePath());
                editor.putInt(KEY_ACTIVE_OTA_BUILD, targetBuild);
                editor.putString(KEY_ACTIVE_OTA_VERSION, targetVersion);
                editor.putInt(KEY_ACTIVE_OTA_NATIVE_BUILD, UpdateCheckWorker.resolveBuildConfigBuildNumber());
                if (targetBuild > 0) {
                    editor.putInt(UpdateCheckWorker.KEY_CURRENT_BUILD, targetBuild);
                    editor.putInt(UpdateCheckWorker.KEY_LAST_NOTIFIED_BUILD, targetBuild);
                }
                editor.putBoolean(UpdateCheckWorker.KEY_PENDING_OPEN_DIALOG, false);
                editor.apply();

                SharedPreferences capPrefs = ctx.getSharedPreferences(CAP_WEBVIEW_PREFS, Context.MODE_PRIVATE);
                capPrefs.edit().putString(CAP_SERVER_BASE_PATH_KEY, finalDir.getAbsolutePath()).apply();

                clearNotificationInternal(ctx);
                pruneOldBundles(bundlesRoot, finalDir.getName());

                emitProgress(100L, 100L, 100, 0.0, 1, mirrorCount, "jsDelivr CDN السريع", "applying");

                JSObject out = new JSObject();
                out.put("applied", true);
                out.put("version", targetVersion);
                out.put("buildNumber", targetBuild);
                call.resolve(out);

                final String finalBundlePath = finalDir.getAbsolutePath();
                Activity activity = getActivity();
                Bridge b = getBridge();
                if (activity != null && b != null) {
                    activity.runOnUiThread(() -> {
                        try {
                            b.setServerBasePath(finalBundlePath);
                            if (b.getWebView() != null) {
                                b.getWebView().post(() -> {
                                    try {
                                        b.getWebView().loadUrl(b.getAppUrl());
                                        b.getWebView().clearHistory();
                                    } catch (Throwable ignored) {
                                        // Non-fatal
                                    }
                                });
                            }
                        } catch (Throwable ignored) {
                            // Will apply on next launch
                        }
                    });
                }
            } catch (CancelledException ce) {
                deleteRecursive(stageDir);
                JSObject out = new JSObject();
                out.put("applied", false);
                out.put("cancelled", true);
                call.resolve(out);
            } catch (Throwable t) {
                deleteRecursive(stageDir);
                JSObject out = new JSObject();
                out.put("applied", false);
                out.put("fallbackRequired", true);
                out.put("error", t.getMessage() != null ? t.getMessage() : "delta_failed");
                call.resolve(out);
            } finally {
                disconnectActiveConnection();
                downloadInProgress.set(false);
            }
        });
    }

    private long downloadSingleFileWithVerify(String urlStr, File destFile, String expectedSha256) throws IOException {
        HttpURLConnection conn = null;
        File tempFile = new File(destFile.getParentFile(), destFile.getName() + ".dtmp");
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("Accept-Encoding", "identity");
            conn.setRequestProperty("User-Agent", "TaibahNet-Android-DeltaOTA/2.1");
            activeConnection.set(conn);
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("HTTP " + code);
            }
            long written = 0L;
            byte[] buf = new byte[STREAM_BUFFER_BYTES];
            try (InputStream in = new BufferedInputStream(conn.getInputStream(), STREAM_BUFFER_BYTES);
                 BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(tempFile), STREAM_BUFFER_BYTES)) {
                int r;
                while ((r = in.read(buf)) != -1) {
                    if (cancelRequested.get()) throw new IOException("cancelled");
                    if (r > 0) {
                        out.write(buf, 0, r);
                        written += r;
                    }
                }
                out.flush();
            }
            if (expectedSha256 != null && !expectedSha256.isEmpty()) {
                String actual = computeSha256Hex(tempFile);
                if (!expectedSha256.equalsIgnoreCase(actual)) {
                    deleteQuietly(tempFile);
                    throw new IOException("SHA-256 mismatch");
                }
            }
            if (destFile.exists()) deleteQuietly(destFile);
            if (!tempFile.renameTo(destFile)) {
                throw new IOException("rename failed");
            }
            return written;
        } finally {
            deleteQuietly(tempFile);
            if (conn != null) {
                try { conn.disconnect(); } catch (Throwable ignored) {}
                activeConnection.compareAndSet(conn, null);
            }
        }
    }

    private static String computeSha256Hex(File file) throws IOException {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[STREAM_BUFFER_BYTES];
            try (InputStream in = new BufferedInputStream(new FileInputStream(file), STREAM_BUFFER_BYTES)) {
                int r;
                while ((r = in.read(buf)) != -1) {
                    if (r > 0) md.update(buf, 0, r);
                }
            }
            byte[] digest = md.digest();
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                sb.append(String.format(Locale.US, "%02x", b & 0xff));
            }
            return sb.toString();
        } catch (Exception e) {
            throw new IOException("SHA-256 unavailable");
        }
    }

    private static void copyDirectoryRecursive(File src, File dst) throws IOException {
        if (src.isDirectory()) {
            if (!dst.exists() && !dst.mkdirs()) {
                throw new IOException("mkdirs failed: " + dst.getName());
            }
            File[] children = src.listFiles();
            if (children != null) {
                for (File child : children) {
                    copyDirectoryRecursive(child, new File(dst, child.getName()));
                }
            }
        } else if (src.isFile()) {
            File parent = dst.getParentFile();
            if (parent != null && !parent.exists()) {
                //noinspection ResultOfMethodCallIgnored
                parent.mkdirs();
            }
            byte[] buf = new byte[STREAM_BUFFER_BYTES];
            try (InputStream in = new BufferedInputStream(new FileInputStream(src), STREAM_BUFFER_BYTES);
                 BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(dst), STREAM_BUFFER_BYTES)) {
                int r;
                while ((r = in.read(buf)) != -1) {
                    if (r > 0) out.write(buf, 0, r);
                }
                out.flush();
            }
        }
    }

    private void downloadMirrorStream(
            String initialUrl,
            File partFile,
            long existingBytes,
            long expectedBytes,
            int mirrorIndex,
            int mirrorCount,
            String mirrorLabel
    ) throws Exception {
        String currentUrl = initialUrl;
        HttpURLConnection conn = null;
        ScheduledFuture<?> stallTask = null;

        try {
            int responseCode = -1;
            for (int hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
                if (cancelRequested.get()) {
                    throw new CancelledException();
                }

                URL url = new URL(currentUrl);
                conn = (HttpURLConnection) url.openConnection();
                activeConnection.set(conn);

                conn.setRequestMethod("GET");
                conn.setInstanceFollowRedirects(false); // Manual cross-domain redirect handling
                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                conn.setUseCaches(false);
                conn.setRequestProperty("User-Agent", "TaibahNet-Android");
                conn.setRequestProperty("Accept-Encoding", "identity");
                conn.setRequestProperty("Cache-Control", "no-cache");

                if (existingBytes > 0L) {
                    conn.setRequestProperty("Range", "bytes=" + existingBytes + "-");
                }

                responseCode = conn.getResponseCode();
                if (responseCode == HttpURLConnection.HTTP_MOVED_PERM
                        || responseCode == HttpURLConnection.HTTP_MOVED_TEMP
                        || responseCode == HttpURLConnection.HTTP_SEE_OTHER
                        || responseCode == 307
                        || responseCode == 308) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    activeConnection.compareAndSet(conn, null);
                    conn = null;
                    if (location == null || location.trim().isEmpty()) {
                        throw new IOException("رابط إعادة توجيه فارغ (HTTP " + responseCode + ")");
                    }
                    currentUrl = new URL(url, location.trim()).toString();
                    continue;
                }
                break;
            }

            if (conn == null) {
                throw new IOException("تجاوز الحد الأقصى لإعادة التوجيه");
            }

            // HTTP 416 Range Not Satisfiable — check if file is already complete, else restart from 0
            if (responseCode == 416 && existingBytes > 0L) {
                conn.disconnect();
                activeConnection.compareAndSet(conn, null);
                try {
                    verifyZipIntegrity(partFile);
                    return; // Already complete!
                } catch (Throwable ignored) {
                    deleteQuietly(partFile);
                    throw new IOException("إعادة بدء التحميل من البداية");
                }
            }

            boolean appendMode;
            long downloaded;
            long totalBytes;
            long serverContentLength = -1L;

            if (responseCode == HttpURLConnection.HTTP_PARTIAL && existingBytes > 0L) {
                appendMode = true;
                downloaded = existingBytes;
                long contentLen = getContentLengthSafe(conn);
                long rangeTotal = parseTotalFromContentRange(conn.getHeaderField("Content-Range"));
                if (rangeTotal > 0L) {
                    serverContentLength = rangeTotal;
                    totalBytes = rangeTotal;
                } else if (contentLen > 0L) {
                    serverContentLength = existingBytes + contentLen;
                    totalBytes = serverContentLength;
                } else {
                    totalBytes = expectedBytes;
                }
            } else if (responseCode >= 200 && responseCode < 300) {
                appendMode = false;
                downloaded = 0L;
                long contentLen = getContentLengthSafe(conn);
                if (contentLen > 0L) {
                    serverContentLength = contentLen;
                    totalBytes = contentLen;
                } else {
                    totalBytes = expectedBytes;
                }
            } else {
                throw new IOException("استجابة السيرفر غير صالحة (HTTP " + responseCode + ")");
            }

            final HttpURLConnection watchedConn = conn;
            final AtomicLong lastDataAt = new AtomicLong(SystemClock.elapsedRealtime());
            final AtomicBoolean stalledFlag = new AtomicBoolean(false);

            // 10-second 0-KB/s stall watchdog: disconnects hung socket immediately
            stallTask = watchdogExecutor.scheduleAtFixedRate(() -> {
                if (cancelRequested.get()) {
                    try {
                        watchedConn.disconnect();
                    } catch (Throwable ignored) {
                        // ignore
                    }
                    return;
                }
                long idleMs = SystemClock.elapsedRealtime() - lastDataAt.get();
                if (idleMs >= STALL_TIMEOUT_MS) {
                    stalledFlag.set(true);
                    try {
                        watchedConn.disconnect();
                    } catch (Throwable ignored) {
                        // ignore
                    }
                }
            }, 1, 1, TimeUnit.SECONDS);

            byte[] buffer = new byte[STREAM_BUFFER_BYTES];
            long lastEmitAt = SystemClock.elapsedRealtime();
            long windowStartAt = lastEmitAt;
            long windowBytes = 0L;

            try (InputStream in = new BufferedInputStream(conn.getInputStream(), STREAM_BUFFER_BYTES);
                 BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(partFile, appendMode), STREAM_BUFFER_BYTES)) {

                int read;
                while ((read = in.read(buffer)) != -1) {
                    if (cancelRequested.get()) {
                        throw new CancelledException();
                    }
                    if (read > 0) {
                        out.write(buffer, 0, read);
                        downloaded += read;
                        windowBytes += read;
                        long now = SystemClock.elapsedRealtime();
                        lastDataAt.set(now);

                        if (now - lastEmitAt >= PROGRESS_INTERVAL_MS) {
                            long elapsedMs = Math.max(1L, now - windowStartAt);
                            double speedKbps = (windowBytes / 1024.0) / (elapsedMs / 1000.0);
                            int pct = computePercent(downloaded, totalBytes);
                            emitProgress(downloaded, totalBytes, pct, speedKbps, mirrorIndex, mirrorCount, mirrorLabel, "downloading");
                            lastEmitAt = now;
                            // Smooth sliding speed window every 1.2s
                            if (elapsedMs >= 1200L) {
                                windowStartAt = now;
                                windowBytes = 0L;
                            }
                        }
                    }
                }
                out.flush();
            } catch (IOException ioErr) {
                if (cancelRequested.get()) {
                    throw new CancelledException();
                }
                if (stalledFlag.get()) {
                    throw new IOException("توقف تدفق البيانات لمدة 10 ثوانٍ (0 KB/s)");
                }
                throw ioErr;
            }

            if (downloaded <= 0L) {
                throw new IOException("الملف المستلم فارغ");
            }
            if (serverContentLength > 0L && downloaded != serverContentLength) {
                throw new IOException("عدم تطابق حجم الحزمة مع السيرفر (" + downloaded + "/" + serverContentLength + ")");
            }
            if (serverContentLength <= 0L && expectedBytes > 0L && downloaded != expectedBytes) {
                throw new IOException("عدم تطابق حجم الحزمة المتوقع (" + downloaded + "/" + expectedBytes + ")");
            }
            if (partFile.length() != downloaded) {
                throw new IOException("حجم الملف المحفوظ على الجهاز لا يطابق الحجم المستلم (" + partFile.length() + "/" + downloaded + ")");
            }

            emitProgress(downloaded, Math.max(downloaded, totalBytes), 95, 0.0, mirrorIndex, mirrorCount, mirrorLabel, "downloading");
        } finally {
            if (stallTask != null) {
                stallTask.cancel(true);
            }
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {
                    // ignore
                }
                activeConnection.compareAndSet(conn, null);
            }
        }
    }

    /**
     * Strictly verifies the downloaded ZIP archive via `new ZipFile(file)` BEFORE extracting or applying:
     * ensures valid central directory, non-empty entries, presence & readability of `index.html`.
     */
    private void verifyZipIntegrity(File zipFile) throws CorruptZipException {
        if (zipFile == null || !zipFile.isFile() || zipFile.length() < 128L) {
            throw new CorruptZipException("حزمة التحديث غير مكتملة أو صغيرة جداً.");
        }
        try (ZipFile zf = new ZipFile(zipFile)) {
            if (zf.size() <= 0) {
                throw new CorruptZipException("حزمة التحديث فارغة.");
            }
            ZipEntry indexEntry = null;
            Enumeration<? extends ZipEntry> entries = zf.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String name = entry.getName();
                if (name == null) continue;
                if (name.contains("..")) {
                    throw new CorruptZipException("مسار غير آمن داخل حزمة التحديث.");
                }
                if (!entry.isDirectory()) {
                    String normalized = name.replace("\\", "/");
                    if ("index.html".equals(normalized) || normalized.endsWith("/index.html")) {
                        if (indexEntry == null || normalized.length() < indexEntry.getName().length()) {
                            indexEntry = entry;
                        }
                    }
                }
            }
            if (indexEntry == null) {
                throw new CorruptZipException("ملف index.html غير موجود داخل حزمة التحديث.");
            }
            // Verify index.html entry decompresses cleanly (CRC check)
            try (InputStream is = zf.getInputStream(indexEntry)) {
                byte[] buf = new byte[4096];
                int total = 0;
                int r;
                while ((r = is.read(buf)) != -1) {
                    total += r;
                }
                if (total <= 0) {
                    throw new CorruptZipException("ملف index.html داخل التحديث فارغ.");
                }
            }
        } catch (CorruptZipException cze) {
            throw cze;
        } catch (Throwable t) {
            throw new CorruptZipException("ملف التحديث تالف أو غير مكتمل: " + (t.getMessage() != null ? t.getMessage() : "ZIP error"));
        }
    }

    /**
     * Safely extracts verified ZIP into `destDir` with Zip Slip canonical path guard
     * and returns the directory containing `index.html`.
     */
    private File extractVerifiedZip(File zipFile, File destDir) throws IOException {
        if (!destDir.exists() && !destDir.mkdirs()) {
            throw new IOException("تعذر إنشاء مجلد استخراج التحديث.");
        }
        String canonicalDest = destDir.getCanonicalPath() + File.separator;
        File discoveredRoot = null;

        try (ZipFile zf = new ZipFile(zipFile)) {
            Enumeration<? extends ZipEntry> entries = zf.entries();
            byte[] buffer = new byte[STREAM_BUFFER_BYTES];

            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String entryName = entry.getName();
                if (entryName == null || entryName.trim().isEmpty()) continue;

                File outFile = new File(destDir, entryName);
                String canonicalOut = outFile.getCanonicalPath();
                if (!canonicalOut.startsWith(canonicalDest)) {
                    throw new IOException("تم رفض مسار غير آمن أثناء فك الضغط.");
                }

                if (entry.isDirectory()) {
                    if (!outFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        outFile.mkdirs();
                    }
                    continue;
                }

                File parent = outFile.getParentFile();
                if (parent != null && !parent.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    parent.mkdirs();
                }

                try (InputStream in = zf.getInputStream(entry);
                     BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(outFile), STREAM_BUFFER_BYTES)) {
                    int r;
                    while ((r = in.read(buffer)) != -1) {
                        out.write(buffer, 0, r);
                    }
                    out.flush();
                }

                if ("index.html".equals(outFile.getName())) {
                    if (discoveredRoot == null || outFile.getParentFile().getAbsolutePath().length() < discoveredRoot.getAbsolutePath().length()) {
                        discoveredRoot = outFile.getParentFile();
                    }
                }
            }
        }

        if (discoveredRoot == null || !new File(discoveredRoot, "index.html").isFile()) {
            deleteRecursive(destDir);
            throw new IOException("تعذر العثور على index.html بعد فك ضغط التحديث.");
        }
        return discoveredRoot;
    }

    private void emitProgress(
            long downloadedBytes,
            long totalBytes,
            int percent,
            double speedKbps,
            int mirrorIndex,
            int mirrorCount,
            String mirrorLabel,
            String status
    ) {
        try {
            JSObject payload = new JSObject();
            payload.put("downloadedBytes", downloadedBytes);
            payload.put("totalBytes", totalBytes);
            payload.put("percent", Math.max(0, Math.min(100, percent)));
            payload.put("speedKbps", Math.round(Math.max(0.0, speedKbps) * 10.0) / 10.0);
            payload.put("mirrorIndex", mirrorIndex);
            payload.put("mirrorCount", mirrorCount);
            payload.put("mirrorLabel", mirrorLabel);
            payload.put("status", status);
            notifyListeners("otaProgress", payload, false);
        } catch (Throwable ignored) {
            // Non-fatal UI notification error
        }
    }

    private static int computePercent(long downloaded, long total) {
        if (downloaded <= 0L) {
            return 0;
        }
        if (total <= 0L) {
            return Math.min(90, Math.max(1, (int) ((downloaded / 16384L) % 88) + 1));
        }
        int pct = (int) Math.round((downloaded * 94.0) / total);
        return Math.max(0, Math.min(95, pct));
    }

    private static int resolveApkVersionCode() {
        try {
            Class<?> bc = Class.forName("net.taibah.wireless.BuildConfig");
            return bc.getField("VERSION_CODE").getInt(null);
        } catch (Throwable ignored) {
            return 1;
        }
    }

    private static long getContentLengthSafe(HttpURLConnection conn) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            return conn.getContentLengthLong();
        }
        String header = conn.getHeaderField("Content-Length");
        if (header != null) {
            try {
                return Long.parseLong(header.trim());
            } catch (NumberFormatException ignored) {
                // fall through
            }
        }
        return conn.getContentLength();
    }

    private static long parseTotalFromContentRange(String contentRange) {
        if (contentRange == null) return -1L;
        int slash = contentRange.lastIndexOf('/');
        if (slash < 0 || slash + 1 >= contentRange.length()) return -1L;
        String totalStr = contentRange.substring(slash + 1).trim();
        if ("*".equals(totalStr)) return -1L;
        try {
            return Long.parseLong(totalStr);
        } catch (NumberFormatException ignored) {
            return -1L;
        }
    }

    private static String detectMirrorLabel(String url, int index) {
        String lower = url != null ? url.toLowerCase(Locale.US) : "";
        if (lower.contains("jsdelivr.net")) return "jsDelivr CDN السريع";
        if (lower.contains("raw.githubusercontent.com")) return "GitHub Raw المباشر";
        if (lower.contains("github.com")) return "GitHub Releases الرسمي";
        return "سيرفر التحديث #" + index;
    }

    private void disconnectActiveConnection() {
        HttpURLConnection c = activeConnection.getAndSet(null);
        if (c != null) {
            try {
                c.disconnect();
            } catch (Throwable ignored) {
                // Non-fatal
            }
        }
    }

    private void pruneOldBundles(File bundlesRoot, String keepDirName) {
        try {
            File[] children = bundlesRoot.listFiles();
            if (children == null) return;
            for (File child : children) {
                if (child != null && !child.getName().equals(keepDirName)) {
                    deleteRecursive(child);
                }
            }
        } catch (Throwable ignored) {
            // Non-fatal cleanup
        }
    }

    private static void deleteQuietly(File file) {
        if (file != null && file.exists()) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
    }

    private static void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File c : children) {
                    deleteRecursive(c);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    private void clearNotificationInternal(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(UpdateCheckWorker.NOTIFICATION_ID);
            }
        } catch (Throwable ignored) {
            // Non-fatal
        }
    }

    private static class CancelledException extends Exception {
        CancelledException() {
            super("cancelled");
        }
    }

    private static class CorruptZipException extends Exception {
        CorruptZipException(String message) {
            super(message);
        }
    }
}
