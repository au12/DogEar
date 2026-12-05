package io.github.au12.dogear.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import io.github.au12.dogear.R

/** DogEar on a phone: ink on paper, and one colour for the corner you fold. */

@Immutable
data class Paper(
    val paper: Color,
    val leaf: Color,
    val board: Color,
    val ink: Color,
    val ink2: Color,
    val pencil: Color,
    val faint: Color,
    val rule: Color,
    val fold: Color,
    val danger: Color,
    val dark: Boolean,
)

val LightPaper = Paper(
    paper = Color(0xFFFDFDFC),
    leaf = Color(0xFFF5F6F4),
    board = Color(0xFFECEDEA),
    ink = Color(0xFF1D2230),
    ink2 = Color(0xFF3A4152),
    pencil = Color(0xFF5F6774),
    faint = Color(0xFF8A919C),
    rule = Color(0xFFDCDFE1),
    fold = Color(0xFFC2410C),
    danger = Color(0xFFB42318),
    dark = false,
)

val DarkPaper = Paper(
    paper = Color(0xFF1D2027),
    leaf = Color(0xFF191B21),
    board = Color(0xFF15171C),
    ink = Color(0xFFE7E9EE),
    ink2 = Color(0xFFC6CAD3),
    pencil = Color(0xFF9AA1AD),
    faint = Color(0xFF737A86),
    rule = Color(0xFF2C3039),
    fold = Color(0xFFE0703C),
    danger = Color(0xFFFF8A7A),
    dark = true,
)

val LocalPaper = staticCompositionLocalOf { LightPaper }

@OptIn(ExperimentalTextApi::class)
private fun next(weight: Int, italic: Boolean = false) = Font(
    if (italic) R.font.atkinson_next_italic else R.font.atkinson_next,
    weight = FontWeight(weight),
    style = if (italic) FontStyle.Italic else FontStyle.Normal,
    variationSettings = FontVariation.Settings(FontVariation.weight(weight)),
)

val Atkinson = FontFamily(
    next(400), next(500), next(600), next(700), next(800),
    next(400, true), next(700, true),
)

@OptIn(ExperimentalTextApi::class)
val AtkinsonMono = FontFamily(Font(R.font.atkinson_mono, FontWeight.Normal, variationSettings = FontVariation.Settings(FontVariation.weight(400))))

private fun type(): Typography {
    val base = TextStyle(fontFamily = Atkinson)
    return Typography(
        displaySmall = base.copy(fontSize = 34.sp, fontWeight = FontWeight(800), letterSpacing = (-0.5).sp, lineHeight = 40.sp),
        headlineMedium = base.copy(fontSize = 28.sp, fontWeight = FontWeight(800), letterSpacing = (-0.3).sp, lineHeight = 34.sp),
        headlineSmall = base.copy(fontSize = 24.sp, fontWeight = FontWeight(750), letterSpacing = (-0.2).sp, lineHeight = 30.sp),
        titleLarge = base.copy(fontSize = 21.sp, fontWeight = FontWeight(750), lineHeight = 27.sp),
        titleMedium = base.copy(fontSize = 17.sp, fontWeight = FontWeight(700), lineHeight = 23.sp),
        titleSmall = base.copy(fontSize = 15.sp, fontWeight = FontWeight(700), lineHeight = 20.sp),
        bodyLarge = base.copy(fontSize = 17.sp, lineHeight = 25.sp),
        bodyMedium = base.copy(fontSize = 15.sp, lineHeight = 21.sp),
        bodySmall = base.copy(fontSize = 13.sp, lineHeight = 18.sp),
        labelLarge = base.copy(fontSize = 15.sp, fontWeight = FontWeight(700)),
        labelMedium = base.copy(fontSize = 13.sp, fontWeight = FontWeight(650)),
        labelSmall = base.copy(fontSize = 12.sp, fontWeight = FontWeight(600)),
    )
}

private fun scheme(p: Paper): ColorScheme = if (p.dark) {
    darkColorScheme(
        primary = p.ink, onPrimary = p.paper, primaryContainer = p.rule, onPrimaryContainer = p.ink,
        secondary = p.fold, onSecondary = Color.White, secondaryContainer = p.fold, onSecondaryContainer = Color.White,
        tertiary = p.fold, background = p.paper, onBackground = p.ink, surface = p.paper, onSurface = p.ink,
        surfaceVariant = p.leaf, onSurfaceVariant = p.pencil, surfaceContainer = p.leaf, surfaceContainerLow = p.paper,
        surfaceContainerHigh = p.leaf, surfaceContainerHighest = p.rule, surfaceContainerLowest = p.board,
        outline = p.faint, outlineVariant = p.rule, error = p.danger, onError = Color.Black,
    )
} else {
    lightColorScheme(
        primary = p.ink, onPrimary = p.paper, primaryContainer = p.board, onPrimaryContainer = p.ink,
        secondary = p.fold, onSecondary = Color.White, secondaryContainer = p.fold, onSecondaryContainer = Color.White,
        tertiary = p.fold, background = p.paper, onBackground = p.ink, surface = p.paper, onSurface = p.ink,
        surfaceVariant = p.leaf, onSurfaceVariant = p.pencil, surfaceContainer = p.leaf, surfaceContainerLow = p.paper,
        surfaceContainerHigh = p.leaf, surfaceContainerHighest = p.board, surfaceContainerLowest = Color.White,
        outline = p.faint, outlineVariant = p.rule, error = p.danger, onError = Color.White,
    )
}

@Composable
fun DogEarTheme(theme: String, content: @Composable () -> Unit) {
    val dark = when (theme) {
        "dark" -> true
        "light" -> false
        else -> isSystemInDarkTheme()
    }
    val p = if (dark) DarkPaper else LightPaper
    CompositionLocalProvider(LocalPaper provides p) {
        MaterialTheme(colorScheme = scheme(p), typography = type(), content = content)
    }
}
