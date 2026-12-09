# 保留 WebView JavascriptInterface 桥接方法，避免开启混淆时被移除
-keepclassmembers class com.yijing.divination.MainActivity$YijingAndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
