package com.aksale.nativeapp

import java.math.BigDecimal
import java.math.RoundingMode
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.util.Locale

/** Immutable receipt input. Money is stored in minor units: MMK=1 kyat, CNY=1 fen. */
data class ReceiptLine(
    val name: String,
    val quantityMilli: Long,
    val unitPriceMinor: Long,
    val lineTotalMinor: Long
)

data class ReceiptPayment(
    val method: String,
    val amountMinor: Long,
    val reference: String = ""
)

data class ReceiptData(
    val shopName: String,
    val receiptNumber: String,
    val dateText: String,
    val currencyCode: String,
    val lines: List<ReceiptLine>,
    val subtotalMinor: Long,
    val discountMinor: Long,
    val totalMinor: Long,
    val payments: List<ReceiptPayment>,
    val changeMinor: Long = 0,
    val balanceDueMinor: Long = 0,
    val customerName: String? = null,
    val footer: String? = null,
    val qrPayload: String? = null
)

enum class ReceiptWidth(val columns: Int) {
    MM_58(32), MM_80(48), CUSTOM_42(42), CUSTOM_56(56)
}

/**
 * Produces printer-independent Unicode receipt rows. A platform renderer can
 * turn these rows into bitmap/PDF or ESC/POS raster data. Myanmar text must be
 * rasterized; it must not be sent as an assumed CP437/ASCII code page.
 */
object ReceiptLayout {
    fun render(data: ReceiptData, width: ReceiptWidth = ReceiptWidth.MM_58): List<String> {
        validate(data)
        val columns = width.columns
        val rows = mutableListOf<String>()
        fun add(value: String = "") { rows += takeClusters(value, columns).padEnd(columns) }
        fun centered(value: String) {
            val text = takeClusters(value, columns)
            val left = ((columns - graphemeClusters(text).size) / 2).coerceAtLeast(0)
            add(" ".repeat(left) + text)
        }
        fun pair(label: String, value: String) {
            val right = takeClusters(value, columns)
            val rightWidth = graphemeClusters(right).size
            val left = takeClusters(label, (columns - rightWidth - 1).coerceAtLeast(0))
            val leftWidth = graphemeClusters(left).size
            add(left + " ".repeat((columns - leftWidth - rightWidth).coerceAtLeast(1)) + right)
        }
        fun rule() = add("-".repeat(columns))
        fun amount(value: Long) = money(value, data.currencyCode)

        centered(data.shopName.trim())
        centered("RECEIPT")
        pair("No.", data.receiptNumber)
        pair("Date", data.dateText)
        data.customerName?.takeIf { it.isNotBlank() }?.let { wrap("Customer: $it", columns).forEach(::add) }
        rule()
        data.lines.forEach { line ->
            wrap(line.name, columns).forEach(::add)
            val qty = formatQuantity(line.quantityMilli)
            pair("$qty x ${amount(line.unitPriceMinor)}", amount(line.lineTotalMinor))
        }
        rule()
        pair("Subtotal", amount(data.subtotalMinor))
        if (data.discountMinor > 0) pair("Discount", "-${amount(data.discountMinor)}")
        pair("TOTAL", amount(data.totalMinor))
        data.payments.forEach { payment ->
            pair(payment.method, amount(payment.amountMinor))
            payment.reference.takeIf { it.isNotBlank() }?.let { wrap("Ref: $it", columns).forEach(::add) }
        }
        if (data.changeMinor > 0) pair("Change", amount(data.changeMinor))
        if (data.balanceDueMinor > 0) pair("Balance due", amount(data.balanceDueMinor))
        data.footer?.takeIf { it.isNotBlank() }?.let {
            rule()
            wrap(it, columns).forEach(::add)
        }
        return rows
    }

    fun wrap(value: String, columns: Int): List<String> {
        require(columns > 0) { "Receipt width must be positive." }
        val text = value.trim()
        if (text.isEmpty()) return listOf("")
        val result = mutableListOf<String>()
        var current = StringBuilder()
        text.split(Regex("\\s+")).forEach { word ->
            val clusters = graphemeClusters(word)
            if (clusters.size > columns) {
                if (current.isNotEmpty()) { result += current.toString(); current = StringBuilder() }
                var chunkCount = 0
                var chunk = StringBuilder()
                clusters.forEach { cluster ->
                    if (chunkCount == columns) {
                        result += chunk.toString()
                        chunk = StringBuilder()
                        chunkCount = 0
                    }
                    chunk.append(cluster)
                    chunkCount++
                }
                if (chunk.isNotEmpty()) current.append(chunk)
            } else {
                val currentWidth = graphemeClusters(current.toString()).size
                val extra = if (current.isEmpty()) 0 else 1
                if (currentWidth + extra + clusters.size > columns) {
                    if (current.isNotEmpty()) result += current.toString()
                    current = StringBuilder(word)
                } else {
                    if (current.isNotEmpty()) current.append(' ')
                    current.append(word)
                }
            }
        }
        if (current.isNotEmpty()) result += current.toString()
        return result.ifEmpty { listOf("") }
    }

    /**
     * Keeps combining marks, Myanmar virama stacks, variation selectors,
     * emoji modifiers and joined sequences together when wrapping printer rows.
     * The layout is rasterized, so cluster count is a safer logical column
     * estimate than UTF-16 length or raw code-point count.
     */
    private fun graphemeClusters(value: String): List<String> {
        val result = mutableListOf<StringBuilder>()
        var regionalIndicatorCount = 0
        value.codePoints().toArray().forEach { cp ->
            val type = Character.getType(cp)
            val isMark = type == Character.NON_SPACING_MARK.toInt() ||
                type == Character.COMBINING_SPACING_MARK.toInt() ||
                type == Character.ENCLOSING_MARK.toInt()
            val isVariationSelector = cp in 0xFE00..0xFE0F || cp in 0xE0100..0xE01EF
            val isEmojiModifier = cp in 0x1F3FB..0x1F3FF
            val isRegionalIndicator = cp in 0x1F1E6..0x1F1FF
            val previous = result.lastOrNull()
            val previousCodePoints = previous?.codePoints()?.toArray() ?: intArrayOf()
            val joinsPrevious = previous != null && (
                isMark || isVariationSelector || isEmojiModifier || cp == 0x200D ||
                    previousCodePoints.lastOrNull() == 0x200D ||
                    previousCodePoints.lastOrNull() == 0x1039 ||
                    (isRegionalIndicator && regionalIndicatorCount % 2 == 1)
                )
            if (joinsPrevious) {
                previous!!.append(String(Character.toChars(cp)))
            } else {
                result += StringBuilder(String(Character.toChars(cp)))
            }
            if (isRegionalIndicator) regionalIndicatorCount++ else if (cp != 0x200D && !isMark) regionalIndicatorCount = 0
        }
        return result.map { it.toString() }
    }

    private fun takeClusters(value: String, maxClusters: Int): String =
        graphemeClusters(value).take(maxClusters.coerceAtLeast(0)).joinToString("")

    /** Formats MMK as whole kyat and CNY from fen to yuan. */
    fun money(minor: Long, currencyCode: String): String {
        val currency = currencyCode.trim().uppercase(Locale.ROOT)
        require(currency in setOf("MMK", "CNY")) { "Unsupported currency." }
        val value = if (currency == "CNY") {
            BigDecimal.valueOf(minor).divide(BigDecimal.valueOf(100), 2, RoundingMode.UNNECESSARY)
        } else {
            BigDecimal.valueOf(minor)
        }
        val pattern = if (currency == "CNY") "#,##0.00" else "#,##0"
        val formatter = DecimalFormat(pattern, DecimalFormatSymbols(Locale.US))
        formatter.roundingMode = RoundingMode.UNNECESSARY
        return formatter.format(value)
    }

    private fun formatQuantity(milli: Long): String {
        require(milli >= 0) { "Quantity cannot be negative." }
        return BigDecimal.valueOf(milli).divide(BigDecimal.valueOf(1000))
            .stripTrailingZeros().toPlainString()
    }

    private fun expectedLineTotal(line: ReceiptLine): Long =
        BigDecimal.valueOf(line.quantityMilli)
            .multiply(BigDecimal.valueOf(line.unitPriceMinor))
            .divide(BigDecimal.valueOf(1000), 0, RoundingMode.HALF_UP)
            .longValueExact()

    private fun validate(data: ReceiptData) {
        require(data.shopName.isNotBlank()) { "Shop name is required." }
        require(data.receiptNumber.isNotBlank()) { "Receipt number is required." }
        val currency = data.currencyCode.trim().uppercase(Locale.ROOT)
        require(currency in setOf("MMK", "CNY")) { "Unsupported currency." }
        require(data.lines.isNotEmpty()) { "Receipt must contain at least one item." }
        require(data.lines.all {
            it.name.isNotBlank() && it.quantityMilli > 0 &&
                it.unitPriceMinor >= 0 && it.lineTotalMinor >= 0 &&
                it.lineTotalMinor == expectedLineTotal(it)
        }) { "Receipt item data is invalid or its line total does not reconcile." }
        val calculatedSubtotal = data.lines.fold(0L) { total, line ->
            Math.addExact(total, line.lineTotalMinor)
        }
        require(data.subtotalMinor >= 0 && data.discountMinor >= 0 &&
            data.discountMinor <= data.subtotalMinor &&
            calculatedSubtotal == data.subtotalMinor &&
            data.totalMinor == data.subtotalMinor - data.discountMinor
        ) { "Receipt totals do not reconcile." }
        require(data.payments.all { it.method.isNotBlank() && it.amountMinor > 0 }) {
            "Receipt payment data is invalid."
        }
        val paid = data.payments.fold(0L) { total, payment ->
            Math.addExact(total, payment.amountMinor)
        }
        require(data.changeMinor >= 0 && data.balanceDueMinor >= 0) {
            "Receipt balance is invalid."
        }
        require(data.changeMinor <= data.payments
            .filter { it.method.trim().uppercase(Locale.ROOT) == "CASH" }
            .fold(0L) { total, payment -> Math.addExact(total, payment.amountMinor) }
        ) { "Change cannot exceed the cash tender amount." }
        require(Math.addExact(Math.subtractExact(paid, data.changeMinor), data.balanceDueMinor) == data.totalMinor) {
            "Payments, change and balance due do not reconcile with the sale total."
        }
    }
}
