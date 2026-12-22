package com.aksale.nativeapp

import android.content.Context
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.room.*
import androidx.room.ColumnInfo
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import java.util.UUID
import kotlin.math.abs

private const val PREVIEW_SHOP_ID = "LOCAL_PREVIEW_ONLY"

@Entity(
    tableName = "products",
    indices = [
        Index(value = ["shopId", "sku"], unique = true),
        Index(value = ["shopId", "barcode"]),
        Index(value = ["shopId", "archived", "name"])
    ]
)
data class ProductEntity(
    @PrimaryKey val id: String = UUID.randomUUID().toString(),
    val shopId: String = PREVIEW_SHOP_ID,
    val name: String,
    val sku: String,
    val barcode: String = "",
    val category: String = "",
    val unit: String = "ခု",
    val stockMilli: Long = 0,
    @ColumnInfo(defaultValue = "0") val alertMilli: Long = 0,
    @ColumnInfo(defaultValue = "'MMK'") val currencyCode: String = "MMK",
    val retailPriceMinor: Long = 0,
    val wholesalePriceMinor: Long = 0,
    val costPriceMinor: Long = 0,
    @ColumnInfo(defaultValue = "''") val imageUrl: String = "",
    @ColumnInfo(defaultValue = "''") val imagePath: String = "",
    val archived: Boolean = false,
    val updatedAtMillis: Long = System.currentTimeMillis()
)

@Dao
interface ProductDao {
    @Query("""
        SELECT * FROM products
        WHERE shopId = :shopId AND archived = :archived
          AND (
            :query = ''
            OR name LIKE '%' || :query || '%' COLLATE NOCASE
            OR sku LIKE '%' || :query || '%' COLLATE NOCASE
            OR barcode LIKE '%' || :query || '%' COLLATE NOCASE
            OR category LIKE '%' || :query || '%' COLLATE NOCASE
          )
        ORDER BY name COLLATE NOCASE
        LIMIT 200
    """)
    fun observeSearch(shopId: String, query: String, archived: Boolean): Flow<List<ProductEntity>>

    @Query("SELECT COUNT(*) FROM products WHERE shopId = :shopId AND archived = 0")
    fun observeActiveCount(shopId: String): Flow<Int>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insert(product: ProductEntity)

    @Update
    suspend fun update(product: ProductEntity): Int

    @Query("""
        UPDATE products
        SET archived = :archived, updatedAtMillis = :updatedAtMillis
        WHERE id = :id AND shopId = :shopId
    """)
    suspend fun setArchived(id: String, shopId: String, archived: Boolean, updatedAtMillis: Long): Int
}

@Database(entities = [ProductEntity::class, SyncOutboxEntity::class], version = 4, exportSchema = false)
abstract class AkSaleDatabase : RoomDatabase() {
    abstract fun products(): ProductDao
    abstract fun syncOutbox(): SyncOutboxDao

    companion object {
        internal val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("""
                    CREATE TABLE IF NOT EXISTS products_new (
                        id TEXT NOT NULL PRIMARY KEY,
                        shopId TEXT NOT NULL,
                        name TEXT NOT NULL,
                        sku TEXT NOT NULL,
                        barcode TEXT NOT NULL,
                        category TEXT NOT NULL,
                        unit TEXT NOT NULL,
                        stockMilli INTEGER NOT NULL,
                        retailPriceMmk INTEGER NOT NULL,
                        wholesalePriceMmk INTEGER NOT NULL,
                        costPriceMmk INTEGER NOT NULL,
                        archived INTEGER NOT NULL,
                        updatedAtMillis INTEGER NOT NULL
                    )
                """.trimIndent())
                db.execSQL("""
                    INSERT INTO products_new (
                        id, shopId, name, sku, barcode, category, unit,
                        stockMilli, retailPriceMmk, wholesalePriceMmk,
                        costPriceMmk, archived, updatedAtMillis
                    )
                    SELECT
                        CAST(id AS TEXT), 'LOCAL_PREVIEW_ONLY', name, sku,
                        COALESCE(barcode, ''), COALESCE(category, ''), 'ခု',
                        CAST(ROUND(stock * 1000) AS INTEGER),
                        CAST(ROUND(retail) AS INTEGER),
                        CAST(ROUND(wholesale) AS INTEGER),
                        0, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000
                    FROM products
                """.trimIndent())
                db.execSQL("DROP TABLE products")
                db.execSQL("ALTER TABLE products_new RENAME TO products")
                db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS index_products_shopId_sku ON products(shopId, sku)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_products_shopId_barcode ON products(shopId, barcode)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_products_shopId_archived_name ON products(shopId, archived, name)")
            }
        }

        internal val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("""
                    CREATE TABLE IF NOT EXISTS sync_outbox (
                        operationId TEXT NOT NULL PRIMARY KEY,
                        shopId TEXT NOT NULL,
                        entityType TEXT NOT NULL,
                        entityId TEXT NOT NULL,
                        operationType TEXT NOT NULL,
                        payloadJson TEXT NOT NULL,
                        status TEXT NOT NULL,
                        attempts INTEGER NOT NULL,
                        createdAtMillis INTEGER NOT NULL,
                        lastError TEXT
                    )
                """.trimIndent())
                db.execSQL("CREATE INDEX IF NOT EXISTS index_sync_outbox_shopId_status_createdAtMillis ON sync_outbox(shopId, status, createdAtMillis)")
            }
        }

        internal val MIGRATION_3_4 = object : Migration(3, 4) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE products RENAME COLUMN retailPriceMmk TO retailPriceMinor")
                db.execSQL("ALTER TABLE products RENAME COLUMN wholesalePriceMmk TO wholesalePriceMinor")
                db.execSQL("ALTER TABLE products RENAME COLUMN costPriceMmk TO costPriceMinor")
                db.execSQL("ALTER TABLE products ADD COLUMN alertMilli INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE products ADD COLUMN currencyCode TEXT NOT NULL DEFAULT 'MMK'")
                db.execSQL("ALTER TABLE products ADD COLUMN imageUrl TEXT NOT NULL DEFAULT ''")
                db.execSQL("ALTER TABLE products ADD COLUMN imagePath TEXT NOT NULL DEFAULT ''")
            }
        }

        @Volatile private var instance: AkSaleDatabase? = null

        fun get(context: Context): AkSaleDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    AkSaleDatabase::class.java,
                    "ak-sale-native.db"
                )
                    .addMigrations(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4)
                    .build()
                    .also { instance = it }
            }
    }
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            val database = remember { AkSaleDatabase.get(this) }
            NativeCatalogScreen(database.products(), ProductRepository(database))
        }
    }
}

@Composable
private fun NativeCatalogScreen(dao: ProductDao, repository: ProductRepository) {
    var query by remember { mutableStateOf("") }
    var debouncedQuery by remember { mutableStateOf("") }
    var showArchived by remember { mutableStateOf(false) }
    var editorProduct by remember { mutableStateOf<ProductEntity?>(null) }
    var showEditor by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("Local-only preview database") }
    val scope = rememberCoroutineScope()

    LaunchedEffect(query) {
        delay(140)
        debouncedQuery = query.trim()
    }

    val productsFlow = remember(debouncedQuery, showArchived, dao) {
        dao.observeSearch(PREVIEW_SHOP_ID, debouncedQuery, showArchived)
    }
    val products by productsFlow.collectAsState(initial = emptyList())
    val activeCount by dao.observeActiveCount(PREVIEW_SHOP_ID).collectAsState(initial = 0)
    val pendingSyncCount by repository.observePendingCount(PREVIEW_SHOP_ID).collectAsState(initial = 0)

    MaterialTheme {
        Scaffold { padding ->
            Column(
                Modifier.fillMaxSize().padding(padding).padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(9.dp)
            ) {
                Text("AK Sale — Native Android", style = MaterialTheme.typography.headlineSmall)
                Text("LOCAL PREVIEW ONLY · Active products: $activeCount · Pending local sync: $pendingSyncCount")
                Text("Cloud account is not connected; changes remain on this device.", style = MaterialTheme.typography.labelSmall)
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text("Search name / SKU / barcode / category") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = {
                        editorProduct = null
                        showEditor = true
                    }, modifier = Modifier.weight(1f)) { Text("Add product") }
                    OutlinedButton(onClick = { showArchived = !showArchived }) {
                        Text(if (showArchived) "Active items" else "Archived")
                    }
                }
                Text(message, style = MaterialTheme.typography.bodySmall)
                HorizontalDivider()
                LazyColumn(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(7.dp)
                ) {
                    items(products, key = { it.id }) { item ->
                        ElevatedCard(Modifier.fillMaxWidth()) {
                            Column(
                                Modifier.fillMaxWidth().padding(11.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                Text(item.name, style = MaterialTheme.typography.titleMedium)
                                Text("SKU: " + item.sku + " · Barcode: " + item.barcode.ifBlank { "—" })
                                Text("Stock: " + formatMilli(item.stockMilli) + " " + item.unit + " · Retail: " + formatMoneyMinor(item.retailPriceMinor, item.currencyCode) + " " + item.currencyCode)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (!showArchived) {
                                        TextButton(onClick = {
                                            editorProduct = item
                                            showEditor = true
                                        }) { Text("Edit") }
                                        TextButton(onClick = {
                                            scope.launch {
                                                repository.setArchived(item.id, PREVIEW_SHOP_ID, true)
                                                message = "Product archived. It remains recoverable."
                                            }
                                        }) { Text("Archive") }
                                    } else {
                                        TextButton(onClick = {
                                            scope.launch {
                                                repository.setArchived(item.id, PREVIEW_SHOP_ID, false)
                                                message = "Product restored."
                                            }
                                        }) { Text("Restore") }
                                    }
                                }
                            }
                        }
                    }
                }
                Text(products.size.toString() + " result(s) · showing up to 200", style = MaterialTheme.typography.labelSmall)
            }
        }
    }

    if (showEditor) {
        ProductEditorDialog(
            product = editorProduct,
            onDismiss = { showEditor = false },
            onSave = { edited ->
                scope.launch {
                    try {
                        repository.saveProduct(edited, isNew = editorProduct == null)
                        message = "Product saved on this device."
                        showEditor = false
                    } catch (error: Exception) {
                        message = "Save failed. Check duplicate SKU and required values."
                    }
                }
            }
        )
    }
}

@Composable
private fun ProductEditorDialog(
    product: ProductEntity?,
    onDismiss: () -> Unit,
    onSave: (ProductEntity) -> Unit
) {
    var name by remember(product?.id) { mutableStateOf(product?.name ?: "") }
    var sku by remember(product?.id) { mutableStateOf(product?.sku ?: "") }
    var barcode by remember(product?.id) { mutableStateOf(product?.barcode ?: "") }
    var category by remember(product?.id) { mutableStateOf(product?.category ?: "") }
    var unit by remember(product?.id) { mutableStateOf(product?.unit ?: "ခု") }
    var stock by remember(product?.id) { mutableStateOf(product?.let { formatMilli(it.stockMilli) } ?: "0") }
    var alert by remember(product?.id) { mutableStateOf(product?.let { formatMilli(it.alertMilli) } ?: "0") }
    var currencyCode by remember(product?.id) { mutableStateOf(product?.currencyCode ?: "MMK") }
    var retail by remember(product?.id) { mutableStateOf(product?.retailPriceMinor?.let { formatMoneyMinor(it, product.currencyCode) } ?: "0") }
    var wholesale by remember(product?.id) { mutableStateOf(product?.wholesalePriceMinor?.let { formatMoneyMinor(it, product.currencyCode) } ?: "0") }
    var cost by remember(product?.id) { mutableStateOf(product?.costPriceMinor?.let { formatMoneyMinor(it, product.currencyCode) } ?: "0") }
    var imageUrl by remember(product?.id) { mutableStateOf(product?.imageUrl ?: "") }
    var imagePath by remember(product?.id) { mutableStateOf(product?.imagePath ?: "") }
    var error by remember(product?.id) { mutableStateOf("") }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            modifier = Modifier.fillMaxWidth(0.94f).heightIn(max = 620.dp),
            shape = MaterialTheme.shapes.large,
            tonalElevation = 5.dp
        ) {
            Column(
                Modifier.padding(16.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(7.dp)
            ) {
                Text(if (product == null) "Add product" else "Edit product", style = MaterialTheme.typography.titleLarge)
                OutlinedTextField(name, { name = it }, label = { Text("Product name *") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(sku, { sku = it }, label = { Text("SKU *") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(barcode, { barcode = it }, label = { Text("Barcode") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(category, { category = it }, label = { Text("Category") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(unit, { unit = it }, label = { Text("Unit") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(stock, { stock = it }, label = { Text("Stock (up to 3 decimals)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(alert, { alert = it }, label = { Text("Low-stock alert quantity") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                Text("Currency: $currencyCode (managed from shop settings after login)")
                OutlinedTextField(retail, { retail = it }, label = { Text("Retail price ($currencyCode)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(wholesale, { wholesale = it }, label = { Text("Wholesale price ($currencyCode)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(cost, { cost = it }, label = { Text("Purchase cost ($currencyCode) · local preview only") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
                Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                    TextButton(onClick = onDismiss) { Text("Cancel") }
                    Button(onClick = {
                        val cleanName = name.trim()
                        val cleanSku = sku.trim().uppercase()
                        val qty = parseMilli(stock)
                        val lowStockAlert = parseMilli(alert)
                        val r = parseMoneyMinor(retail, currencyCode)
                        val w = parseMoneyMinor(wholesale, currencyCode)
                        val c = parseMoneyMinor(cost, currencyCode)
                        if (cleanName.isBlank() || cleanSku.isBlank()) {
                            error = "Product name and SKU are required."
                        } else if (qty == null || lowStockAlert == null || r == null || w == null || c == null || unit.isBlank()) {
                            error = "Enter valid stock, alert quantity and prices for $currencyCode."
                        } else {
                            onSave(
                                ProductEntity(
                                    id = product?.id ?: UUID.randomUUID().toString(),
                                    shopId = PREVIEW_SHOP_ID,
                                    name = cleanName,
                                    sku = cleanSku,
                                    barcode = barcode.trim(),
                                    category = category.trim(),
                                    unit = unit.trim(),
                                    stockMilli = qty,
                                    alertMilli = lowStockAlert,
                                    currencyCode = currencyCode,
                                    retailPriceMinor = r,
                                    wholesalePriceMinor = w,
                                    costPriceMinor = c,
                                    imageUrl = imageUrl,
                                    imagePath = imagePath,
                                    archived = false,
                                    updatedAtMillis = System.currentTimeMillis()
                                )
                            )
                        }
                    }) { Text("Save") }
                }
            }
        }
    }
}

internal fun parseMmk(input: String): Long? = parseMoneyMinor(input, "MMK")

internal fun parseMoneyMinor(input: String, currencyCode: String): Long? {
    val code = currencyCode.trim().uppercase()
    val decimals = when (code) {
        "MMK" -> 0
        "CNY" -> 2
        else -> return null
    }
    val clean = input.trim()
    val wholePattern = "(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)"
    val pattern = if (decimals == 0) {
        Regex("^$wholePattern$")
    } else {
        Regex("^$wholePattern(?:[.][0-9]{1,$decimals})?$")
    }
    if (!pattern.matches(clean)) return null
    val normalized = clean.replace(",", "")
    val parts = normalized.split(".")
    val whole = parts[0].toLongOrNull() ?: return null
    val fractionText = parts.getOrNull(1).orEmpty()
    val factor = if (decimals == 0) 1L else 100L
    val fraction = fractionText.padEnd(decimals, '0').ifEmpty { "0" }.toLongOrNull() ?: return null
    return try {
        Math.addExact(Math.multiplyExact(whole, factor), fraction)
    } catch (_: ArithmeticException) {
        null
    }
}

internal fun formatMoneyMinor(value: Long, currencyCode: String): String =
    when (currencyCode.trim().uppercase()) {
        "MMK" -> value.toString()
        "CNY" -> "${value / 100L}." + (value % 100L).toString().padStart(2, '0')
        else -> value.toString()
    }

internal fun parseMilli(input: String): Long? {
    val clean = input.trim()
    val validQuantity = Regex("^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:[.][0-9]{1,3})?$")
    if (!validQuantity.matches(clean)) return null
    val normalized = clean.replace(",", "")
    val parts = normalized.split(".")
    val whole = parts[0].toLongOrNull() ?: return null
    val fractionText = parts.getOrNull(1).orEmpty()
    val fraction = fractionText.padEnd(3, '0').ifEmpty { "0" }.toLongOrNull() ?: return null
    return try {
        Math.addExact(Math.multiplyExact(whole, 1000L), fraction)
    } catch (_: ArithmeticException) {
        null
    }
}

internal fun formatMilli(value: Long): String {
    val whole = value / 1000L
    val fraction = abs(value % 1000L).toString().padStart(3, '0').trimEnd('0')
    return if (fraction.isEmpty()) whole.toString() else "$whole.$fraction"
}
