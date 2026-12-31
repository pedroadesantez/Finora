package io.github.pedroadesantez.finora

import java.time.Duration
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

/** One notification of Finora, as the server lists it. Amounts are left out on purpose. */
data class Reminder(val id: String, val type: String, val name: String, val date: LocalDate?)

/** What to say and when. Kept apart from Android, so that it can be tested by itself. */
object Reminders {
    private val START: LocalTime = LocalTime.of(8, 0)
    private val END: LocalTime = LocalTime.of(21, 0)
    private val DAY = DateTimeFormatter.ofPattern("d MMMM", Locale.ENGLISH)

    /** How long until it is eight in the morning again. */
    fun untilNext(now: ZonedDateTime): Duration {
        val today = now.with(START)
        return Duration.between(now, if (today.isAfter(now)) today else now.plusDays(1).with(START))
    }

    /** A check that was held up must not wake anyone at night. */
    fun mayDisturb(time: LocalTime) = time >= START && time < END

    /**
     * Marks a reminder as shown. A bill comes back on the day it is due, because its first reminder
     * can be days old by then.
     */
    fun keyOf(reminder: Reminder, today: LocalDate) =
        if (reminder.type == "bill_due" && reminder.date == today) "${reminder.id}:today"
        else reminder.id

    /** Null for a kind this version of the app does not know. */
    fun textOf(reminder: Reminder, today: LocalDate): String? {
        val name = reminder.name
        val on = when (val date = reminder.date) {
            null -> ""
            today -> "today"
            today.plusDays(1) -> "tomorrow"
            else -> "on ${DAY.format(date)}"
        }
        return when (reminder.type) {
            "bill_due" -> "$name is due $on"
            "bill_overdue" -> "$name was due $on and is not paid yet"
            "budget_near" -> "Your $name budget is almost used"
            "budget_over" -> "You are over your $name budget"
            "goal_reached" -> "You reached your goal: $name"
            "invoice_overdue" -> "$name has not paid you yet"
            "purchase_due" -> "Pay $name, due $on"
            "spending_high" -> "You are spending more than usual on $name"
            "large_expense" -> "$name was larger than usual"
            "possible_duplicate" -> "$name may be recorded twice"
            "balance_low" -> "Your accounts may fall below zero $on"
            else -> null
        }
    }
}
