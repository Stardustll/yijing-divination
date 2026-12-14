package com.yijing.divination

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

/**
 * 易道卷宗 Android 原生宿主 Activity。
 * 通过 WebViewAssetLoader 将本地 assets/www/ 映射至 https://appassets.androidplatform.net/assets/www/，
 * 保障原生 ES Modules、静态 JSON 经文加载、IndexedDB 离线持久化及远程账号双向同步完整运行。
 */
class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var pendingSaveContent: String? = null

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        fileChooserCallback?.onReceiveValue(uris)
        fileChooserCallback = null
    }

    private val createDocumentLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val content = pendingSaveContent
        pendingSaveContent = null
        val uri = result.data?.data
        if (result.resultCode == RESULT_OK && uri != null && content != null) {
            try {
                contentResolver.openOutputStream(uri)?.use { stream ->
                    stream.write(content.toByteArray(Charsets.UTF_8))
                }
            } catch (_: Exception) {
            }
        }
    }

    private companion object {
        const val ASSET_HOST = "appassets.androidplatform.net"
        const val ENTRY_URL = "https://appassets.androidplatform.net/assets/www/index.html"
        const val COLOR_PAPER_DAY = "#F6F1E7"
        const val COLOR_INK_DARK = "#151311"
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Suppress("DEPRECATION")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        rootContainer = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor(COLOR_PAPER_DAY))
        }

        // WebView versions before 113 do not enable DevTools automatically for debug APKs.
        WebView.setWebContentsDebuggingEnabled((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0)
        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor(COLOR_PAPER_DAY))
        }
        rootContainer.addView(webView)
        setContentView(rootContainer)

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        applySystemBarTheme(isDark = false)

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = false
            displayZoomControls = false
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0)
                WebSettings.MIXED_CONTENT_ALWAYS_ALLOW else WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }

        webView.addJavascriptInterface(YijingAndroidBridge(), "YijingAndroid")

        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(
                webView,
                "window.__YIJING_PLATFORM__ = 'android-apk';",
                setOf("https://$ASSET_HOST")
            )
        }

        webView.setDownloadListener { url, _, _, _, _ ->
            if (url.startsWith("http://") || url.startsWith("https://")) {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                } catch (_: ActivityNotFoundException) {
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback
                val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                return try {
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: ActivityNotFoundException) {
                    fileChooserCallback?.onReceiveValue(null)
                    fileChooserCallback = null
                    false
                }
            }
        }
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val uri = request.url
                if (uri.host != ASSET_HOST) return null
                // This origin contains only packaged assets. Never send missing paths (e.g. /api/meta) to DNS.
                val response = assetLoader.shouldInterceptRequest(uri)
                    ?: return WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), null)
                val path = uri.path.orEmpty().lowercase()
                if (path.endsWith(".mjs") || path.endsWith(".js")) {
                    response.mimeType = "application/javascript"
                } else if (path.endsWith(".webmanifest")) {
                    response.mimeType = "application/manifest+json"
                } else if (path.endsWith(".svg")) {
                    response.mimeType = "image/svg+xml"
                }
                return response
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val uri = request.url
                if (uri.host == ASSET_HOST) return false
                val scheme = uri.scheme?.lowercase()
                if (scheme == "http" || scheme == "https") {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    return true
                }
                return false
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                view.evaluateJavascript(
                    """
                    (function() {
                      window.__YIJING_PLATFORM__ = 'android-apk';
                      var syncTheme = function() {
                        if (!window.YijingAndroid) return;
                        var dark = document.documentElement.getAttribute('data-theme') === 'dark';
                        window.YijingAndroid.setTheme(dark);
                      };
                      syncTheme();
                      if (!window.__yijingThemeObserver) {
                        window.__yijingThemeObserver = new MutationObserver(syncTheme);
                        window.__yijingThemeObserver.observe(document.documentElement, {
                          attributes: true,
                          attributeFilter: ['data-theme']
                        });
                      }
                    })();
                    """.trimIndent(),
                    null
                )
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript("Boolean(window.__yijingCloseTopOverlay && window.__yijingCloseTopOverlay())") { raw ->
                    if (raw == "true") return@evaluateJavascript
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        })

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(ENTRY_URL)
        }
    }

    @Suppress("DEPRECATION")
    private fun applySystemBarTheme(isDark: Boolean) {
        val bgColor = Color.parseColor(if (isDark) COLOR_INK_DARK else COLOR_PAPER_DAY)
        rootContainer.setBackgroundColor(bgColor)
        webView.setBackgroundColor(bgColor)
        window.statusBarColor = bgColor
        window.navigationBarColor = bgColor
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    inner class YijingAndroidBridge {
        @JavascriptInterface
        fun setTheme(isDark: Boolean) {
            runOnUiThread {
                applySystemBarTheme(isDark)
            }
        }

        @JavascriptInterface
        fun saveFile(filename: String, mimeType: String, content: String) {
            runOnUiThread {
                val safeName = filename.ifBlank { "yijing-export.json" }
                val safeMime = mimeType.ifBlank { "application/octet-stream" }
                pendingSaveContent = content
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = safeMime
                    putExtra(Intent.EXTRA_TITLE, safeName)
                }
                try {
                    createDocumentLauncher.launch(intent)
                } catch (_: ActivityNotFoundException) {
                    pendingSaveContent = null
                }
            }
        }
    }
}
