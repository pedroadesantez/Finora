package io.github.pedroadesantez.finora

import io.github.pedroadesantez.finora.Links.Place
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LinksTest {
    private val links = Links("https://finora.example.com")

    @Test
    fun onlyFinoraOpensInside() {
        for (own in listOf("", "/", "/accounts?x=1", "/verify-email#token=abc")) {
            assertEquals(Place.INSIDE, links.placeOf("https://finora.example.com$own"))
        }
        for (other in listOf(
            "http://finora.example.com/",
            "https://finora.example.com:8443/",
            "https://finora.example.com.evil.example/",
            "https://finora.example.com@evil.example/",
            "https://someone@finora.example.com/",
            "https://evil.example/https://finora.example.com",
            "mailto:a@example.com",
            "otpauth://totp/Finora:a%40example.com?secret=ABC",
        )) {
            assertEquals(other, Place.OUTSIDE, links.placeOf(other))
        }
    }

    @Test
    fun dangerousLinksOpenNowhere() {
        for (link in listOf(
            "intent://x#Intent;scheme=https;end",
            "file:///sdcard/x",
            "content://x/y",
            "javascript:alert(1)",
            "data:text/html,x",
            "market://details?id=x",
            "",
            "::",
        )) {
            assertEquals(link, Place.NOWHERE, links.placeOf(link))
        }
    }

    @Test
    fun otherAppsCanOnlySendEmailedLinks() {
        assertTrue(links.mayBeSentIn("https://finora.example.com/verify-email#token=abc"))
        assertTrue(links.mayBeSentIn("https://finora.example.com/reset-password#token=abc"))
        assertFalse(links.mayBeSentIn("https://finora.example.com/settings/security"))
        assertFalse(links.mayBeSentIn("https://evil.example/verify-email#token=abc"))
        assertFalse(links.mayBeSentIn("javascript:alert(1)"))
    }
}
