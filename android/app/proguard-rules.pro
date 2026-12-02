# KitabSuno R8 / ProGuard Keep Rules (Add-on D3)

-keepattributes SourceFile,LineNumberTable,Signature,InnerClasses,EnclosingMethod,RuntimeVisibleAnnotations,*Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# WebView JS bridges on MainActivity
-keep class com.kitabsuno.app.MainActivity { *; }
-keep class com.kitabsuno.app.MainActivity$* {
    *;
}
-keepclassmembers class com.kitabsuno.app.MainActivity$* {
    @android.webkit.JavascriptInterface <methods>;
}

# Capacitor Plugins & ActivityCallbacks
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}
-keep class com.kitabsuno.app.LibraryFolderPlugin { *; }
-keep class com.kitabsuno.app.LibraryFolderPlugin$* { *; }
-keep class com.getcapacitor.** { *; }

# Foreground media playback service & AndroidX MediaSession
-keep class com.kitabsuno.app.KitabSunoPlaybackService { *; }
-keep class androidx.media.** { *; }
-keep class android.support.v4.media.** { *; }

# WebView settings & JSON
-keep class android.webkit.WebSettings { *; }
-dontwarn android.webkit.WebView**
