package io.github.pedroadesantez.finora

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Duration
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZonedDateTime

class RemindersTest {
    private val today = LocalDate.of(2026, 12, 31)
    private fun bill(date: LocalDate, type: String = "bill_due") = Reminder("a", type, "Electricity", date)

    @Test
    fun checksAtEightInTheMorning() {
        fun wait(time: String) = Reminders.untilNext(ZonedDateTime.parse("2026-12-31T$time+03:00[Africa/Nairobi]"))
        assertEquals(Duration.ofHours(1), wait("07:00:00"))
        assertEquals(Duration.ofHours(24), wait("08:00:00"))
        assertEquals(Duration.ofHours(17), wait("15:00:00"))
        // The clock goes forward that night, so it is an hour less.
        val spring = ZonedDateTime.parse("2026-03-28T08:00:00+01:00[Europe/Berlin]")
        assertEquals(Duration.ofHours(23), Reminders.untilNext(spring))
    }

    @Test
    fun staysQuietAtNight() {
        for (time in listOf("08:00", "12:30", "20:59")) assertTrue(Reminders.mayDisturb(LocalTime.parse(time)))
        for (time in listOf("21:00", "00:00", "07:59")) assertFalse(Reminders.mayDisturb(LocalTime.parse(time)))
    }

    @Test
    fun saysWhenABillIsDue() {
        assertEquals("Electricity is due today", Reminders.textOf(bill(today), today))
        assertEquals("Electricity is due tomorrow", Reminders.textOf(bill(today.plusDays(1)), today))
        assertEquals("Electricity is due on 3 January", Reminders.textOf(bill(today.plusDays(3)), today))
        assertEquals(
            "Electricity was due on 30 December and is not paid yet",
            Reminders.textOf(bill(today.minusDays(1), "bill_overdue"), today),
        )
        assertNull(Reminders.textOf(Reminder("a", "something_new", "x", null), today))
    }

    @Test
    fun remindsAgainOnTheDayItself() {
        val reminder = bill(today)
        assertEquals("a", Reminders.keyOf(reminder, today.minusDays(3)))
        assertEquals(Reminders.keyOf(reminder, today.minusDays(3)), Reminders.keyOf(reminder, today.minusDays(1)))
        assertNotEquals("a", Reminders.keyOf(reminder, today))
    }
}
