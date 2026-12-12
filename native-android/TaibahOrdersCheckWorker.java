package net.taibah.wireless;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * TaibahOrdersCheckWorker
 *
 * Periodic background WorkManager worker (every 15 minutes) that checks Cloud Firestore
 * for new pending join requests, card topup requests, password reset requests, and unread
 * notifications even when TAIBAH NET is completely closed, then raises real Android
 * Heads-Up system-bar notifications with default sound & vibration on `taibah_orders_channel`.
 */
public class TaibahOrdersCheckWorker extends Worker {

    public static final String ORDERS_CHANNEL_ID = "taibah_orders_channel";
    public static final String ORDERS_CHANNEL_NAME = "إشعارات الطلبات والانضمام — طيبة نت";
    public static final String ORDERS_CHANNEL_DESC = "تنبيهات فورية بصوت واهتزاز لطلبات الانضمام وتغذية الكروت واستعادة كلمة المرور";

    public static final String ORDERS_PREFS_NAME = "taibah_orders_bg_prefs";
    public static final String KEY_BG_UID = "bg_uid";
    public static final String KEY_BG_ROLE = "bg_role";
    public static final String KEY_BG_PROJECT_ID = "bg_project_id";
    public static final String KEY_BG_DATABASE_ID = "bg_database_id";
    public static final String KEY_BG_API_KEY = "bg_api_key";
    public static final String KEY_BG_REFRESH_TOKEN = "bg_refresh_token";
    public static final String KEY_BG_ID_TOKEN = "bg_id_token";
    public static final String KEY_BG_NOTIFIED_IDS = "bg_notified_ids_json";

    public static final String EXTRA_NOTIFICATION_ROUTE = "TAIBAH_NOTIFICATION_ROUTE";
    public static final String KEY_PENDING_ROUTE = "pending_notification_route";

    private static final int CONNECT_TIMEOUT_MS = 10000;
    private static final int READ_TIMEOUT_MS = 12000;
    private static final int MAX_STORED_IDS = 220;

    public TaibahOrdersCheckWorker(@NonNull Context context, @NonNull WorkerParameters workerParams) {
        super(context, workerParams);
    }

    /**
     * Ensures the high-importance Android 8+ notification channel exists with sound, vibration, and heads-up display.
     */
    public static void ensureOrdersNotificationChannel(@NonNull Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            NotificationChannel existing = nm.getNotificationChannel(ORDERS_CHANNEL_ID);
            if (existing != null) return;

            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            AudioAttributes audioAttrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();

            NotificationChannel channel = new NotificationChannel(
                    ORDERS_CHANNEL_ID,
                    ORDERS_CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription(ORDERS_CHANNEL_DESC);
            channel.enableVibration(true);
            channel.setVibrationPattern(new long[]{0L, 220L, 110L, 220L});
            channel.enableLights(true);
            channel.setLightColor(0xFF2563EB);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            if (soundUri != null) {
                channel.setSound(soundUri, audioAttrs);
            }
            nm.createNotificationChannel(channel);
        } catch (Throwable ignored) {
            // Non-fatal
        }
    }

    /**
     * Displays a real Android status-bar Heads-Up notification with default sound, vibration, and direct route deep-link.
     */
    public static boolean showSystemOrderNotification(
            @NonNull Context ctx,
            @NonNull String eventId,
            @NonNull String title,
            @NonNull String body,
            @NonNull String route
    ) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                    return false;
                }
            }
            if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) {
                return false;
            }

            ensureOrdersNotificationChannel(ctx);

            Intent tapIntent = new Intent(ctx, MainActivity.class);
            tapIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            tapIntent.putExtra(EXTRA_NOTIFICATION_ROUTE, route.trim().isEmpty() ? "notifications" : route.trim());

            int notifId = Math.abs((eventId + "_" + route).hashCode());
            if (notifId == 0 || notifId == UpdateCheckWorker.NOTIFICATION_ID) {
                notifId = 8801 + (int) (System.currentTimeMillis() % 10000);
            }

            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pendingIntent = PendingIntent.getActivity(ctx, notifId, tapIntent, piFlags);

            int smallIcon = ctx.getApplicationInfo().icon;
            if (smallIcon == 0) {
                smallIcon = android.R.drawable.ic_popup_reminder;
            }

            Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);

            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, ORDERS_CHANNEL_ID)
                    .setSmallIcon(smallIcon)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                    .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                    .setDefaults(NotificationCompat.DEFAULT_ALL)
                    .setVibrate(new long[]{0L, 220L, 110L, 220L})
                    .setAutoCancel(true)
                    .setColor(0xFF1D4ED8)
                    .setContentIntent(pendingIntent);

            if (soundUri != null) {
                builder.setSound(soundUri);
            }

            NotificationManagerCompat.from(ctx).notify(notifId, builder.build());
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                    return Result.success();
                }
            }
            if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) {
                return Result.success();
            }

            SharedPreferences prefs = ctx.getSharedPreferences(ORDERS_PREFS_NAME, Context.MODE_PRIVATE);
            String uid = prefs.getString(KEY_BG_UID, "").trim();
            String role = prefs.getString(KEY_BG_ROLE, "").trim();
            String projectId = prefs.getString(KEY_BG_PROJECT_ID, "").trim();
            String databaseId = prefs.getString(KEY_BG_DATABASE_ID, "(default)").trim();
            String apiKey = prefs.getString(KEY_BG_API_KEY, "").trim();
            String refreshToken = prefs.getString(KEY_BG_REFRESH_TOKEN, "").trim();
            String cachedIdToken = prefs.getString(KEY_BG_ID_TOKEN, "").trim();

            if (uid.isEmpty() || role.isEmpty() || projectId.isEmpty()) {
                return Result.success();
            }

            String token = exchangeRefreshTokenForIdToken(apiKey, refreshToken);
            if (token == null || token.isEmpty()) {
                token = cachedIdToken;
            } else {
                prefs.edit().putString(KEY_BG_ID_TOKEN, token).apply();
            }
            if (token == null || token.isEmpty()) {
                return Result.success();
            }

            Set<String> notifiedIds = loadNotifiedIds(prefs);
            boolean modified = false;

            if ("super_admin".equals(role)) {
                modified |= checkAdminRegistrations(ctx, projectId, databaseId, token, notifiedIds);
                modified |= checkAdminTopups(ctx, projectId, databaseId, token, notifiedIds);
                modified |= checkAdminPasswordResets(ctx, projectId, databaseId, token, notifiedIds);
                modified |= checkUnreadNotifications(ctx, projectId, databaseId, token, uid, true, notifiedIds);
            } else if ("agent".equals(role)) {
                modified |= checkAgentTopups(ctx, projectId, databaseId, token, uid, notifiedIds);
                modified |= checkAgentRegistrations(ctx, projectId, databaseId, token, uid, notifiedIds);
                modified |= checkUnreadNotifications(ctx, projectId, databaseId, token, uid, false, notifiedIds);
            } else {
                modified |= checkUnreadNotifications(ctx, projectId, databaseId, token, uid, false, notifiedIds);
            }

            if (modified) {
                saveNotifiedIds(prefs, notifiedIds);
            }

            return Result.success();
        } catch (Throwable ignored) {
            return Result.success();
        }
    }

    private boolean checkAdminRegistrations(
            Context ctx, String projectId, String databaseId, String token, Set<String> notifiedIds
    ) {
        JSONObject query = buildSimpleFieldFilterQuery("registrationRequests", "status", "stringValue", "pending", 12);
        List<JSONObject> docs = runFirestoreQuery(projectId, databaseId, token, query);
        boolean changed = false;
        for (JSONObject doc : docs) {
            String docId = extractDocId(doc);
            if (docId.isEmpty()) continue;
            String eventKey = "reg_" + docId;
            if (notifiedIds.contains(eventKey)) continue;

            JSONObject fields = doc.optJSONObject("fields");
            String name = readStr(fields, "name", "مستخدم جديد");
            String phone = readStr(fields, "phone", "");
            String reqRole = readStr(fields, "requestedRole", "client");
            String roleAr = "agent".equals(reqRole) ? "وكيل" : "عميل / نقطة بيع";
            String body = "تقدّم " + name + (phone.isEmpty() ? "" : " (" + phone + ")") + " بطلب انضمام كـ " + roleAr;

            showSystemOrderNotification(ctx, eventKey, "طلب انضمام جديد — طيبة نت", body, "agents_management");
            notifiedIds.add(eventKey);
            changed = true;
        }
        return changed;
    }

    private boolean checkAgentRegistrations(
            Context ctx, String projectId, String databaseId, String token, String uid, Set<String> notifiedIds
    ) {
        JSONObject query = buildSimpleFieldFilterQuery("registrationRequests", "parentAgentId", "stringValue", uid, 12);
        List<JSONObject> docs = runFirestoreQuery(projectId, databaseId, token, query);
        boolean changed = false;
        for (JSONObject doc : docs) {
            String docId = extractDocId(doc);
            if (docId.isEmpty()) continue;
            JSONObject fields = doc.optJSONObject("fields");
            if (!"pending".equals(readStr(fields, "status", ""))) continue;

            String eventKey = "reg_" + docId;
            if (notifiedIds.contains(eventKey)) continue;

            String name = readStr(fields, "name", "عميل جديد");
            String phone = readStr(fields, "phone", "");
            String body = "تقدّم " + name + (phone.isEmpty() ? "" : " (" + phone + ")") + " بطلب انضمام تحت حسابك";
            showSystemOrderNotification(ctx, eventKey, "طلب انضمام عميل جديد", body, "agents_management");
            notifiedIds.add(eventKey);
            changed = true;
        }
        return changed;
    }

    private boolean checkAdminTopups(
            Context ctx, String projectId, String databaseId, String token, Set<String> notifiedIds
    ) {
        JSONObject query = buildSimpleFieldFilterQuery("topupRequests", "status", "stringValue", "pending", 15);
        List<JSONObject> docs = runFirestoreQuery(projectId, databaseId, token, query);
        boolean changed = false;
        for (JSONObject doc : docs) {
            String docId = extractDocId(doc);
            if (docId.isEmpty()) continue;
            String eventKey = "topup_new_" + docId;
            if (notifiedIds.contains(eventKey)) continue;

            JSONObject fields = doc.optJSONObject("fields");
            String requesterName = readStr(fields, "requesterName", "مستخدم");
            long totalCards = readLong(fields, "totalCards", 0L);
            long totalAmount = readLong(fields, "totalAmount", 0L);
            String body = "أرسل " + requesterName + " طلب تغذية (" + totalCards + " كرت"
                    + (totalAmount > 0 ? " — " + totalAmount + " ر.ي" : "") + ")";

            showSystemOrderNotification(ctx, eventKey, "طلب كروت جديد — طيبة نت", body, "topup_requests");
            notifiedIds.add(eventKey);
            changed = true;
        }
        return changed;
    }

    private boolean checkAgentTopups(
            Context ctx, String projectId, String databaseId, String token, String uid, Set<String> notifiedIds
    ) {
        boolean changed = false;
        String[] matchFields = new String[]{"targetId", "targetAgentId"};
        for (String fieldName : matchFields) {
            JSONObject query = buildSimpleFieldFilterQuery("topupRequests", fieldName, "stringValue", uid, 15);
            List<JSONObject> docs = runFirestoreQuery(projectId, databaseId, token, query);
            for (JSONObject doc : docs) {
                String docId = extractDocId(doc);
                if (docId.isEmpty()) continue;
                JSONObject fields = doc.optJSONObject("fields");
                if (!"pending".equals(readStr(fields, "status", ""))) continue;
                if (uid.equals(readStr(fields, "requesterId", ""))) continue;

                String eventKey = "topup_new_" + docId;
                if (notifiedIds.contains(eventKey)) continue;

                String requesterName = readStr(fields, "requesterName", "عميل");
                long totalCards = readLong(fields, "totalCards", 0L);
                long totalAmount = readLong(fields, "totalAmount", 0L);
                String body = "أرسل عميلك " + requesterName + " طلب كروت (" + totalCards + " كرت"
                        + (totalAmount > 0 ? " — " + totalAmount + " ر.ي" : "") + ")";
                showSystemOrderNotification(ctx, eventKey, "طلب كروت جديد من عميلك", body, "topup_requests");
                notifiedIds.add(eventKey);
                changed = true;
            }
        }
        return changed;
    }

    private boolean checkAdminPasswordResets(
            Context ctx, String projectId, String databaseId, String token, Set<String> notifiedIds
    ) {
        JSONObject query = buildSimpleFieldFilterQuery("passwordResetRequests", "status", "stringValue", "pending", 10);
        List<JSONObject> docs = runFirestoreQuery(projectId, databaseId, token, query);
        boolean changed = false;
        for (JSONObject doc : docs) {
            String docId = extractDocId(doc);
            if (docId.isEmpty()) continue;
            String eventKey = "pwd_" + docId;
            if (notifiedIds.contains(eventKey)) continue;

            JSONObject fields = doc.optJSONObject("fields");
            String name = readStr(fields, "name", "مستخدم");
            String phone = readStr(fields, "phone", "");
            String identifier = readStr(fields, "identifier", "");
            String who = !name.isEmpty() ? name : identifier;
            String suffix = !phone.isEmpty() ? " • " + phone : (!identifier.isEmpty() && !identifier.equals(who) ? " • " + identifier : "");

            showSystemOrderNotification(
                    ctx,
                    eventKey,
                    "طلب استعادة كلمة مرور — طيبة نت",
                    who + suffix,
                    "agents_management"
            );
            notifiedIds.add(eventKey);
            changed = true;
        }
        return changed;
    }

    private boolean checkUnreadNotifications(
            Context ctx, String projectId, String databaseId, String token, String uid, boolean isAdmin, Set<String> notifiedIds
    ) {
        JSONObject query = isAdmin
                ? buildSimpleFieldFilterQuery("notifications", "isRead", "booleanValue", false, 15)
                : buildSimpleFieldFilterQuery("notifications", "recipientId", "stringValue", uid, 15);
        List<JSONObject> docs = runFirestoreQuery(projectId, databaseId, token, query);
        boolean changed = false;
        for (JSONObject doc : docs) {
            String docId = extractDocId(doc);
            if (docId.isEmpty()) continue;
            JSONObject fields = doc.optJSONObject("fields");
            if (readBool(fields, "isRead", false)) continue;

            String eventKey = "notif_" + docId;
            if (notifiedIds.contains(eventKey)) continue;

            String title = readStr(fields, "title", "إشعار جديد — طيبة نت");
            String body = readStr(fields, "body", "");
            String route = readStr(fields, "targetRoute", "notifications");
            if (body.isEmpty()) continue;

            showSystemOrderNotification(ctx, eventKey, title, body, route);
            notifiedIds.add(eventKey);
            changed = true;
        }
        return changed;
    }

    private JSONObject buildSimpleFieldFilterQuery(
            String collectionId, String fieldPath, String valueType, Object value, int limit
    ) {
        try {
            JSONObject valObj = new JSONObject();
            valObj.put(valueType, value);

            JSONObject fieldFilter = new JSONObject();
            fieldFilter.put("field", new JSONObject().put("fieldPath", fieldPath));
            fieldFilter.put("op", "EQUAL");
            fieldFilter.put("value", valObj);

            JSONObject sq = new JSONObject();
            sq.put("from", new JSONArray().put(new JSONObject().put("collectionId", collectionId)));
            sq.put("where", new JSONObject().put("fieldFilter", fieldFilter));
            sq.put("limit", limit);

            JSONObject root = new JSONObject();
            root.put("structuredQuery", sq);
            return root;
        } catch (Throwable ignored) {
            return new JSONObject();
        }
    }

    private List<JSONObject> runFirestoreQuery(
            String projectId, String databaseId, String idToken, JSONObject bodyJson
    ) {
        List<JSONObject> result = new ArrayList<>();
        HttpURLConnection conn = null;
        try {
            String urlStr = "https://firestore.googleapis.com/v1/projects/"
                    + URLEncoder.encode(projectId, "UTF-8")
                    + "/databases/" + URLEncoder.encode(databaseId, "UTF-8")
                    + "/documents:runQuery";
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setDoOutput(true);
            conn.setRequestProperty("Authorization", "Bearer " + idToken);
            conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
            conn.setRequestProperty("Accept", "application/json");

            byte[] bytes = bodyJson.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                return result;
            }
            String resp = readStream(conn.getInputStream());
            JSONArray rows = new JSONArray(resp);
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row != null && row.has("document")) {
                    JSONObject doc = row.optJSONObject("document");
                    if (doc != null) result.add(doc);
                }
            }
        } catch (Throwable ignored) {
            // Non-fatal in background worker
        } finally {
            if (conn != null) conn.disconnect();
        }
        return result;
    }

    private String exchangeRefreshTokenForIdToken(String apiKey, String refreshToken) {
        if (apiKey == null || apiKey.isEmpty() || refreshToken == null || refreshToken.isEmpty()) {
            return null;
        }
        HttpURLConnection conn = null;
        try {
            String urlStr = "https://securetoken.googleapis.com/v1/token?key=" + URLEncoder.encode(apiKey, "UTF-8");
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");

            String form = "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(refreshToken, "UTF-8");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(form.getBytes(StandardCharsets.UTF_8));
            }
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return null;
            String resp = readStream(conn.getInputStream());
            JSONObject obj = new JSONObject(resp);
            return obj.optString("id_token", "");
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readStream(InputStream is) throws Exception {
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.toString();
    }

    private static String extractDocId(JSONObject doc) {
        String name = doc.optString("name", "");
        if (name.isEmpty()) return "";
        int slash = name.lastIndexOf('/');
        return slash >= 0 && slash + 1 < name.length() ? name.substring(slash + 1) : name;
    }

    private static String readStr(JSONObject fields, String key, String fallback) {
        if (fields == null || !fields.has(key)) return fallback;
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return fallback;
        String val = f.optString("stringValue", "");
        return val.isEmpty() ? fallback : val;
    }

    private static long readLong(JSONObject fields, String key, long fallback) {
        if (fields == null || !fields.has(key)) return fallback;
        JSONObject f = fields.optJSONObject(key);
        if (f == null) return fallback;
        if (f.has("integerValue")) {
            try {
                return Long.parseLong(f.optString("integerValue", String.valueOf(fallback)));
            } catch (NumberFormatException ignored) {
                return fallback;
            }
        }
        if (f.has("doubleValue")) {
            return Math.round(f.optDouble("doubleValue", fallback));
        }
        return fallback;
    }

    private static boolean readBool(JSONObject fields, String key, boolean fallback) {
        if (fields == null || !fields.has(key)) return fallback;
        JSONObject f = fields.optJSONObject(key);
        if (f == null || !f.has("booleanValue")) return fallback;
        return f.optBoolean("booleanValue", fallback);
    }

    public static Set<String> loadNotifiedIds(SharedPreferences prefs) {
        LinkedHashSet<String> set = new LinkedHashSet<>();
        try {
            String raw = prefs.getString(KEY_BG_NOTIFIED_IDS, "[]");
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                String id = arr.optString(i, "");
                if (!id.isEmpty()) set.add(id);
            }
        } catch (Throwable ignored) {
            // start fresh
        }
        return set;
    }

    public static void saveNotifiedIds(SharedPreferences prefs, Set<String> ids) {
        try {
            List<String> list = new ArrayList<>(ids);
            if (list.size() > MAX_STORED_IDS) {
                list = list.subList(list.size() - MAX_STORED_IDS, list.size());
            }
            JSONArray arr = new JSONArray();
            for (String s : list) arr.put(s);
            prefs.edit().putString(KEY_BG_NOTIFIED_IDS, arr.toString()).apply();
        } catch (Throwable ignored) {
            // non-fatal
        }
    }
}
