package io.github.pedroadesantez.finora

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.webkit.CookieManager
import androidx.core.content.edit
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZonedDateTime
import kotlin.concurrent.thread

/**
 * Asks the server once a day what there is to be reminded of, and shows what is new as a
 * notification of the phone. It uses the sign-in of the app, and does nothing without one.
 */
class ReminderJob : JobService() {
    @Volatile
    private var running: JobParameters? = null

    override fun onStartJob(params: JobParameters): Boolean {
        val cookie = signIn()
        val allowed = getSystemService(NotificationManager::class.java).areNotificationsEnabled()
        val wanted = allowed && Reminders.mayDisturb(LocalTime.now())
        running = params
        thread {
            val found = runCatching { if (wanted && cookie != null) load(cookie) else null }
            Handler(mainLooper).post {
                // Android may have ended the job in the meantime. It then starts it again later.
                if (running !== params) return@post
                running = null
                if (wanted) found.onSuccess { if (it != null) show(it) else signedOut() }
                finish(params, again = found.isFailure)
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        running = null
        return true
    }

    private fun finish(params: JobParameters, again: Boolean) {
        jobFinished(params, again)
        if (!again) schedule(this, if (params.jobId == JOBS[0]) JOBS[1] else JOBS[0])
    }

    /** Null when the person is no longer signed in. Throws when Finora did not answer. */
    private fun load(cookie: String): List<Pair<String?, Reminder>>? {
        val account = get("/auth/session", cookie) ?: return null
        val workspaces = account.getJSONObject("data").getJSONArray("workspaces").objects()
        return workspaces.flatMap { workspace ->
            val path = "/workspaces/${workspace.getString("id")}/notifications"
            val answer = get(path, cookie) ?: return null
            answer.getJSONObject("data").getJSONArray("items").objects()
                .filterNot { it.getBoolean("read") }
                .map {
                    val data = it.getJSONObject("data")
                    val date = if (data.isNull("date")) null else data.getString("date")
                    // The name of the workspace only matters to someone who has several.
                    workspace.getString("name").takeIf { workspaces.size > 1 } to Reminder(
                        it.getString("id"),
                        it.getString("type"),
                        data.getString("name"),
                        date?.let(LocalDate::parse),
                    )
                }
        }
    }

    private fun get(path: String, cookie: String): JSONObject? {
        val connection = URL("${BuildConfig.ORIGIN}/api/v1$path").openConnection() as HttpURLConnection
        return try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 30_000
            // A sleeping server needs about a minute.
            connection.readTimeout = 100_000
            connection.setRequestProperty("Cookie", cookie)
            connection.setRequestProperty("Accept", "application/json")
            when (connection.responseCode) {
                200 -> JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
                401 -> null
                else -> throw IOException("Finora answered ${connection.responseCode}")
            }
        } finally {
            connection.disconnect()
        }
    }

    /** A sign-in ends after a month. Without a word the reminders would just stop. */
    private fun signedOut() {
        val memory = getSharedPreferences("reminders", MODE_PRIVATE)
        if (!memory.getBoolean("working", false)) return
        memory.edit { putBoolean("working", false) }
        notify(this, listOf(getString(R.string.signed_out)), getString(R.string.signed_out_text))
    }

    private fun show(found: List<Pair<String?, Reminder>>) {
        val today = LocalDate.now()
        val memory = getSharedPreferences("reminders", MODE_PRIVATE)
        val before = memory.getStringSet("shown", emptySet()).orEmpty()
        val lines = found
            .filter { (_, reminder) -> Reminders.keyOf(reminder, today) !in before }
            .mapNotNull { (workspace, reminder) ->
                Reminders.textOf(reminder, today)?.let { if (workspace == null) it else "$workspace: $it" }
            }
        // Only what is still there is remembered, so the list cannot grow forever.
        memory.edit {
            putStringSet("shown", found.map { Reminders.keyOf(it.second, today) }.toSet())
            putBoolean("working", true)
        }
        if (lines.isNotEmpty()) notify(this, lines, getString(R.string.open_reminders))
    }

    companion object {
        /** They take turns: Android still counts the job that has just finished as planned. */
        private val JOBS = listOf(1, 2)
        private const val CHANNEL = "reminders"
        const val OPEN = "io.github.pedroadesantez.finora.OPEN_REMINDERS"

        /** The cookies of the page, when they hold a sign-in. */
        fun signIn(): String? = CookieManager.getInstance().getCookie(BuildConfig.ORIGIN)
            ?.takeIf { "finora_session=" in it }

        /** Plans the next check, unless one is waiting already. */
        fun plan(context: Context) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            if (JOBS.all { jobs.getPendingJob(it) == null }) schedule(context, JOBS[0])
        }

        private fun schedule(context: Context, id: Int) {
            val wait = Reminders.untilNext(ZonedDateTime.now()).toMillis()
            context.getSystemService(JobScheduler::class.java).schedule(
                JobInfo.Builder(id, ComponentName(context, ReminderJob::class.java))
                    .setMinimumLatency(wait)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setBackoffCriteria(10 * 60_000L, JobInfo.BACKOFF_POLICY_LINEAR)
                    // Also after the phone was turned off.
                    .setPersisted(true)
                    .build(),
            )
        }

        fun prepare(context: Context) {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(
                    CHANNEL,
                    context.getString(R.string.reminders),
                    NotificationManager.IMPORTANCE_DEFAULT,
                ).apply { description = context.getString(R.string.reminders_about) },
            )
        }

        private fun notify(context: Context, lines: List<String>, hint: String) {
            prepare(context)
            val open = PendingIntent.getActivity(
                context,
                0,
                Intent(context, MainActivity::class.java).setAction(OPEN),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            fun start() = Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_reminder)
                .setColor(context.getColor(R.color.accent))
                .setContentIntent(open)
                .setAutoCancel(true)
            val several = context.resources.getQuantityString(R.plurals.new_reminders, lines.size, lines.size)
            val notification = start()
                // What a locked phone shows when it is set to hide details.
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(start().setContentTitle(several).build())
            if (lines.size == 1) {
                notification.setContentTitle(lines[0]).setContentText(hint)
            } else {
                notification.setContentTitle(several)
                    .setContentText(lines.joinToString(" · "))
                    .setStyle(Notification.InboxStyle().also { lines.take(6).forEach(it::addLine) })
            }
            context.getSystemService(NotificationManager::class.java).notify(1, notification.build())
        }

        private fun JSONArray.objects() = List(length()) { getJSONObject(it) }
    }
}
