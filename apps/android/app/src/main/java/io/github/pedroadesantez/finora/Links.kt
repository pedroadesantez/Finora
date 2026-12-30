package io.github.pedroadesantez.finora

import java.net.URI

/** Decides where a link may open. Kept apart from Android, so that it can be tested by itself. */
class Links(private val origin: String) {
    enum class Place { INSIDE, OUTSIDE, NOWHERE }

    fun placeOf(url: String): Place {
        val scheme = url.substringBefore(':', "").lowercase()
        return when {
            isOwn(url) -> Place.INSIDE
            scheme in OUTSIDE -> Place.OUTSIDE
            else -> Place.NOWHERE
        }
    }

    /** Emailed links that another app may open here. Any other page has to be opened by the person. */
    fun mayBeSentIn(url: String): Boolean {
        if (!isOwn(url)) return false
        return URI(url).path in listOf("/verify-email", "/reset-password")
    }

    private fun isOwn(url: String): Boolean {
        val uri = runCatching { URI(url) }.getOrNull() ?: return false
        // The authority would also hold a user name, as in https://finora.example.com@evil.example
        return uri.rawUserInfo == null &&
            "${uri.scheme}://${uri.authority}".equals(origin, ignoreCase = true)
    }

    private companion object {
        /** otpauth is the link to an authenticator app. */
        val OUTSIDE = setOf("https", "http", "mailto", "tel", "otpauth")
    }
}
