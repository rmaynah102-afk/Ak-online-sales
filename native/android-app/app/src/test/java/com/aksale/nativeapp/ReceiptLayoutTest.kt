package com.aksale.nativeapp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ReceiptLayoutTest {
    private fun sample() = ReceiptData(
        shopName = "AK Hardware",
        receiptNumber = "R-001",
        dateText = "2026-12-23 10:00",
        currencyCode = "MMK",
        lines = listOf(
            ReceiptLine("Cable 2.5mm", 2000, 1500, 3000),
            ReceiptLine("Switch", 1000, 500, 500)
        ),
        subtotalMinor = 3500,
        discountMinor = 500,
        totalMinor = 3000,
        payments = listOf(ReceiptPayment("CASH", 3000)),
        changeMinor = 0,
        balanceDueMinor = 0,
        footer = "Thank you"
    )

    @Test fun rendersShopIdentityAndReconciledTotals() {
        val rows = ReceiptLayout.render(sample())
        assertTrue(rows.any { it.contains("AK Hardware") })
        assertTrue(rows.any { it.contains("3,500") })
        assertTrue(rows.any { it.contains("-500") })
        assertTrue(rows.any { it.contains("3,000") })
    }

    @Test fun supportsBothStandardPaperWidths() {
        val narrow = ReceiptLayout.render(sample(), ReceiptWidth.MM_58)
        val wide = ReceiptLayout.render(sample(), ReceiptWidth.MM_80)
        assertTrue(narrow.all { it.length == 32 })
        assertTrue(wide.all { it.length == 48 })
    }

    @Test fun wrapsMyanmarTextWithoutDroppingCharacters() {
        val source = "မြန်မာကုန်မာဆိုင်င်္က"
        val rows = ReceiptLayout.wrap(source, 5)
        assertEquals(source, rows.joinToString(""))
        // A printer row must never begin with a detached Myanmar combining mark
        // or end with virama while the stacked consonant is pushed to next row.
        assertTrue(rows.none { row ->
            row.isNotEmpty() && Character.getType(row.codePointAt(0)) in setOf(
                Character.NON_SPACING_MARK.toInt(),
                Character.COMBINING_SPACING_MARK.toInt(),
                Character.ENCLOSING_MARK.toInt()
            )
        })
        assertTrue(rows.none { it.endsWith("\u1039") })
    }

    @Test fun wrapsLongAsciiWordsWithoutTruncation() {
        val source = "ABCDEFGHIJKLMN"
        assertEquals(source, ReceiptLayout.wrap(source, 4).joinToString(""))
    }

    @Test fun formatsCnyMinorUnitsAsYuan() {
        assertEquals("1,234.56", ReceiptLayout.money(123456, "CNY"))
        assertEquals("1,234", ReceiptLayout.money(1234, "MMK"))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsTotalsThatDoNotReconcile() {
        ReceiptLayout.render(sample().copy(totalMinor = 3500))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsLineItemsThatDoNotMatchSubtotal() {
        ReceiptLayout.render(sample().copy(subtotalMinor = 3400, totalMinor = 2900))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsIncorrectLineCalculation() {
        val badLines = sample().lines.toMutableList()
        badLines[0] = badLines[0].copy(lineTotalMinor = 2999)
        ReceiptLayout.render(sample().copy(lines = badLines, subtotalMinor = 3499, totalMinor = 2999))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsPaymentChangeAndBalanceMismatch() {
        ReceiptLayout.render(sample().copy(payments = listOf(ReceiptPayment("CASH", 2500))))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsChangeGreaterThanCashTender() {
        ReceiptLayout.render(sample().copy(
            payments = listOf(ReceiptPayment("BANK_TRANSFER", 3500)),
            totalMinor = 3000,
            changeMinor = 500
        ))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsEmptyShopName() {
        ReceiptLayout.render(sample().copy(shopName = " "))
    }
}
