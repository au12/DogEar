# The page calls these through addJavascriptInterface.
-keepclassmembers class io.github.au12.dogear.editor.EditorBridge$Js {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface

# kotlinx.serialization
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
-keepclassmembers class kotlinx.serialization.json.** { *** Companion; }
-keepclasseswithmembers class io.github.au12.dogear.** { kotlinx.serialization.KSerializer serializer(...); }
-keep,includedescriptorclasses class io.github.au12.dogear.**$$serializer { *; }
-keepclassmembers class io.github.au12.dogear.** { *** Companion; }

# OkHttp
-dontwarn okhttp3.internal.platform.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
