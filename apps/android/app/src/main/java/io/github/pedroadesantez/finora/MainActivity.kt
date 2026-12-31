package io.github.pedroadesantez.finora

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.core.content.edit
import androidx.core.graphics.toColorInt
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import kotlin.concurrent.thread

/** Shows Finora full screen, and does for it what a page cannot do by itself on a phone. */
class MainActivity : ComponentActivity() {
    private val links = Links(BuildConfig.ORIGIN)
    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var offline: View
    private lateinit var loading: LoadingView

    /** Whether the app still waits for its first page. */
    private var waiting = false
    private val askAgain = Runnable { web.reload() }
    private val giveUp = Runnable {
        stopWaiting(reached = false)
        web.stopLoading()
    }

    private var choosing: ValueCallback<Array<Uri>>? = null
    private val chooser = registerForActivityResult(StartActivityForResult()) { result ->
        choosing?.onReceiveValue(
            WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data),
        )
        choosing = null
    }

    private val permission = registerForActivityResult(RequestPermission()) { granted ->
        // Android asks to explain only after a real no. Someone who just left is asked again.
        if (granted || Build.VERSION.SDK_INT >= 33 &&
            shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)
        ) remindersAnswered()
    }

    private var saving: ByteArray? = null
    private val saver = registerForActivityResult(StartActivityForResult()) { result ->
        val bytes = saving
        val target = result.data?.data
        saving = null
        if (result.resultCode == RESULT_OK && bytes != null && target != null) write(target, bytes)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // The list of recent apps shows no amounts.
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web = WebView(this)
        offline = offlineView()
        loading = LoadingView(this)
        root = FrameLayout(this).apply {
            addView(web, MATCH_PARENT, MATCH_PARENT)
            addView(offline, MATCH_PARENT, MATCH_PARENT)
            addView(loading, MATCH_PARENT, MATCH_PARENT)
        }
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val types = WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            val space = insets.getInsets(types)
            view.setPadding(space.left, space.top, space.right, space.bottom)
            WindowInsetsCompat.CONSUMED
        }
        prepare(web)
        ReminderJob.prepare(this)
        ReminderJob.plan(this)
        onBackPressedDispatcher.addCallback(this) { goBack() }

        await()
        val sent = sentIn(intent)
        if (sent != null) {
            web.loadUrl(sent)
        } else if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl(BuildConfig.ORIGIN)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        sentIn(intent)?.let {
            await()
            web.loadUrl(it)
        }
    }

    private fun sentIn(intent: Intent) =
        if (intent.action == ReminderJob.OPEN) "${BuildConfig.ORIGIN}/notifications"
        else intent.dataString?.takeIf(links::mayBeSentIn)

    /** Once, and only to someone who is signed in. Later it can be changed in Android's settings. */
    private fun offerReminders() {
        if (Build.VERSION.SDK_INT < 33 || ReminderJob.signIn() == null) return
        val name = Manifest.permission.POST_NOTIFICATIONS
        if (checkSelfPermission(name) == PackageManager.PERMISSION_GRANTED) return
        if (getPreferences(MODE_PRIVATE).getBoolean("offered", false)) return
        AlertDialog.Builder(this)
            .setTitle(R.string.reminders_title)
            .setMessage(R.string.reminders_text)
            .setPositiveButton(R.string.reminders_yes) { _, _ -> permission.launch(name) }
            .setNegativeButton(R.string.reminders_no) { _, _ -> remindersAnswered() }
            .show()
            .listOfButtons().forEach { it.isAllCaps = false }
    }

    private fun remindersAnswered() = getPreferences(MODE_PRIVATE).edit { putBoolean("offered", true) }

    private fun AlertDialog.listOfButtons() =
        listOf(getButton(AlertDialog.BUTTON_POSITIVE), getButton(AlertDialog.BUTTON_NEGATIVE))

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onPause() {
        super.onPause()
        // Otherwise someone who closes the app right after signing in has to do it again.
        CookieManager.getInstance().flush()
    }

    override fun onDestroy() {
        root.removeCallbacks(askAgain)
        root.removeCallbacks(giveUp)
        root.removeView(web)
        web.destroy()
        super.onDestroy()
    }

    // Finora is a JavaScript app, and only its own pages open here.
    @SuppressLint("SetJavaScriptEnabled")
    private fun prepare(web: WebView) {
        web.setBackgroundColor(Color.TRANSPARENT)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString += " FinoraApp/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            // Only pages of this server get the object, and only their main frame is heard.
            WebViewCompat.addWebMessageListener(web, "FinoraApp", setOf(BuildConfig.ORIGIN)) {
                    _, message, _, isMainFrame, _ ->
                if (isMainFrame) message.data?.let(::receive)
            }
        }
    }

    /** What apps/web/src/lib/native.ts sends. */
    private fun receive(text: String) {
        val message = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (message.optString("type")) {
            "theme" -> runCatching { message.getString("color").toColorInt() }
                .onSuccess { show(it, message.optBoolean("dark")) }
            "print" -> print(message.optString("name"))
            "save" -> save(message)
        }
    }

    private fun show(color: Int, dark: Boolean) {
        root.setBackgroundColor(color)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    private fun print(name: String) {
        val title = name.ifBlank { getString(R.string.app_name) }
        getSystemService(PrintManager::class.java)
            .print(title, web.createPrintDocumentAdapter(title), PrintAttributes.Builder().build())
    }

    /** The person chooses the place, so the app needs no access to other files. */
    private fun save(message: JSONObject) {
        saving = runCatching { Base64.decode(message.getString("data"), Base64.DEFAULT) }.getOrNull()
        if (saving == null) return tell(R.string.not_saved)
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(message.optString("mime", "application/octet-stream"))
            .putExtra(Intent.EXTRA_TITLE, message.optString("name", "finora"))
        try {
            saver.launch(intent)
        } catch (_: ActivityNotFoundException) {
            saving = null
            tell(R.string.no_app)
        }
    }

    private fun write(target: Uri, bytes: ByteArray) = thread {
        val done = runCatching {
            contentResolver.openOutputStream(target, "wt")!!.use { it.write(bytes) }
        }.isSuccess
        runOnUiThread { tell(if (done) R.string.saved else R.string.not_saved) }
    }

    /** Closes an open panel first, then goes a page back, and leaves the app from the first page. */
    private fun goBack() {
        if (offline.isVisible || waiting) {
            moveTaskToBack(true)
            return
        }
        web.evaluateJavascript("window.finoraBack ? window.finoraBack() : 'back'") { answer ->
            when {
                answer == "\"closed\"" -> Unit
                answer != "\"leave\"" && web.canGoBack() -> web.goBack()
                else -> moveTaskToBack(true)
            }
        }
    }

    private fun openOutside(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            tell(R.string.no_app)
        }
    }

    private fun tell(text: Int) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    private fun await() {
        waiting = true
        root.removeCallbacks(giveUp)
        root.postDelayed(giveUp, GIVE_UP_AFTER)
        offline.isVisible = false
        loading.show()
    }

    private fun stopWaiting(reached: Boolean) {
        waiting = false
        root.removeCallbacks(askAgain)
        root.removeCallbacks(giveUp)
        offline.isVisible = !reached
        loading.hide()
    }

    /**
     * A server that was asleep can first answer with a page of its host, which is not Finora. That
     * stays hidden, and the app asks again until Finora is there or it has taken too long.
     */
    private fun lookAtPage() {
        if (!waiting) return
        web.evaluateJavascript("document.getElementById('root') !== null") { answer ->
            root.removeCallbacks(askAgain)
            when {
                !waiting -> Unit
                answer == "true" -> {
                    stopWaiting(reached = true)
                    offerReminders()
                }
                else -> root.postDelayed(askAgain, ASK_AGAIN_AFTER)
            }
        }
    }

    private fun offlineView(): View {
        val gap = (24 * resources.displayMetrics.density).toInt()
        fun text(id: Int, size: Float) = TextView(this).apply {
            setText(id)
            textSize = size
            gravity = Gravity.CENTER
            setTextColor(getColor(R.color.ink))
        }
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(gap, gap, gap, gap)
            setBackgroundColor(getColor(R.color.canvas))
            isVisible = false
            // Touches must not reach the page behind it.
            isClickable = true
            addView(text(R.string.offline_title, 22f))
            addView(text(R.string.offline_text, 16f).apply { setPadding(0, gap / 2, 0, gap) })
            addView(
                Button(context).apply {
                    setText(R.string.try_again)
                    // The same as the buttons of the pages.
                    isAllCaps = false
                    textSize = 15f
                    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                    stateListAnimator = null
                    setTextColor(getColor(R.color.on_accent))
                    background = GradientDrawable().apply {
                        setColor(getColor(R.color.accent))
                        cornerRadius = gap.toFloat()
                    }
                    setPadding(gap, 0, gap, 0)
                    setOnClickListener {
                        await()
                        web.reload()
                    }
                },
                WRAP_CONTENT,
                WRAP_CONTENT,
            )
        }
    }

    private inner class Client : WebViewClient() {
        private var failed = false

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            when (links.placeOf(request.url.toString())) {
                Links.Place.INSIDE -> return false
                Links.Place.OUTSIDE -> if (request.isForMainFrame) openOutside(request.url)
                Links.Place.NOWHERE -> Unit
            }
            return true
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            failed = false
        }

        override fun onReceivedError(
            view: WebView,
            request: WebResourceRequest,
            error: WebResourceError,
        ) {
            if (!request.isForMainFrame) return
            failed = true
            stopWaiting(reached = false)
        }

        override fun onPageCommitVisible(view: WebView, url: String) {
            if (!failed) lookAtPage()
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (!failed) lookAtPage()
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(
            view: WebView,
            callback: ValueCallback<Array<Uri>>,
            params: FileChooserParams,
        ): Boolean {
            choosing?.onReceiveValue(null)
            choosing = callback
            return try {
                chooser.launch(params.createIntent())
                true
            } catch (_: ActivityNotFoundException) {
                choosing = null
                tell(R.string.no_app)
                false
            }
        }
    }

    private companion object {
        /** A sleeping server needs about a minute. */
        const val GIVE_UP_AFTER = 90_000L
        const val ASK_AGAIN_AFTER = 3_000L
    }
}
