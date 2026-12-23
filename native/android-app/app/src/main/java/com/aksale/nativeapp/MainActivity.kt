package com.aksale.nativeapp

import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.clickable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.platform.LocalContext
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
import kotlinx.coroutines.tasks.await
import com.google.firebase.firestore.FirebaseFirestore
import java.util.UUID
import java.math.BigDecimal
import java.math.RoundingMode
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

    @Query("SELECT * FROM products WHERE id = :id AND shopId = :shopId LIMIT 1")
    suspend fun findById(id: String, shopId: String): ProductEntity?

    @Query("SELECT * FROM products WHERE shopId = :shopId AND sku = :sku LIMIT 1")
    suspend fun findBySku(shopId: String, sku: String): ProductEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertFromCloud(product: ProductEntity)

    @Query("UPDATE products SET costPriceMinor = :costPriceMinor WHERE id = :id AND shopId = :shopId")
    suspend fun updateCostFromCloud(id: String, shopId: String, costPriceMinor: Long): Int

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

@Database(entities = [ProductEntity::class, SyncOutboxEntity::class, SaleEntity::class, SaleLineEntity::class, SalePaymentEntity::class, StockMovementEntity::class, CustomerLedgerEntity::class], version = 5, exportSchema = false)
abstract class AkSaleDatabase : RoomDatabase() {
    abstract fun products(): ProductDao
    abstract fun syncOutbox(): SyncOutboxDao
    abstract fun sales(): SalesDao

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

        internal val MIGRATION_4_5 = object : Migration(4, 5) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("""
                    CREATE TABLE IF NOT EXISTS sales (
                        id TEXT NOT NULL PRIMARY KEY,
                        shopId TEXT NOT NULL,
                        receiptNumber TEXT NOT NULL,
                        currencyCode TEXT NOT NULL,
                        subtotalMinor INTEGER NOT NULL,
                        discountMinor INTEGER NOT NULL,
                        totalMinor INTEGER NOT NULL,
                        tenderedMinor INTEGER NOT NULL,
                        changeMinor INTEGER NOT NULL,
                        balanceDueMinor INTEGER NOT NULL,
                        status TEXT NOT NULL,
                        customerId TEXT,
                        createdAtMillis INTEGER NOT NULL,
                        createdByUid TEXT NOT NULL,
                        requestFingerprint TEXT NOT NULL
                    )
                """.trimIndent())
                db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS index_sales_shopId_receiptNumber ON sales(shopId, receiptNumber)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_sales_shopId_createdAtMillis ON sales(shopId, createdAtMillis)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_sales_shopId_customerId_createdAtMillis ON sales(shopId, customerId, createdAtMillis)")

                db.execSQL("""
                    CREATE TABLE IF NOT EXISTS sale_lines (
                        id TEXT NOT NULL PRIMARY KEY,
                        saleId TEXT NOT NULL,
                        shopId TEXT NOT NULL,
                        productId TEXT NOT NULL,
                        skuSnapshot TEXT NOT NULL,
                        nameSnapshot TEXT NOT NULL,
                        unit TEXT NOT NULL,
                        currencyCode TEXT NOT NULL,
                        quantityMilli INTEGER NOT NULL,
                        unitPriceMinor INTEGER NOT NULL,
                        lineTotalMinor INTEGER NOT NULL,
                        priceType TEXT NOT NULL,
                        createdAtMillis INTEGER NOT NULL
                    )
                """.trimIndent())
                db.execSQL("CREATE INDEX IF NOT EXISTS index_sale_lines_shopId_saleId ON sale_lines(shopId, saleId)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_sale_lines_shopId_productId_createdAtMillis ON sale_lines(shopId, productId, createdAtMillis)")

                db.execSQL("""
                    CREATE TABLE IF NOT EXISTS sale_payments (
                        id TEXT NOT NULL PRIMARY KEY,
                        saleId TEXT NOT NULL,
                        shopId TEXT NOT NULL,
                        tenderType TEXT NOT NULL,
                        amountMinor INTEGER NOT NULL,
                        reference TEXT NOT NULL,
                        createdAtMillis INTEGER NOT NULL,
                        createdByUid TEXT NOT NULL
                    )
                """.trimIndent())
                db.execSQL("CREATE INDEX IF NOT EXISTS index_sale_payments_shopId_saleId ON sale_payments(shopId, saleId)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_sale_payments_shopId_createdAtMillis ON sale_payments(shopId, createdAtMillis)")

                db.execSQL("""
                    CREATE TABLE IF NOT EXISTS stock_movements (
                        id TEXT NOT NULL PRIMARY KEY,
                        shopId TEXT NOT NULL,
                        productId TEXT NOT NULL,
                        sourceType TEXT NOT NULL,
                        sourceId TEXT NOT NULL,
                        quantityDeltaMilli INTEGER NOT NULL,
                        balanceAfterMilli INTEGER NOT NULL,
                        reason TEXT NOT NULL,
                        createdAtMillis INTEGER NOT NULL,
                        createdByUid TEXT NOT NULL
                    )
                """.trimIndent())
                db.execSQL("CREATE INDEX IF NOT EXISTS index_stock_movements_shopId_productId_createdAtMillis ON stock_movements(shopId, productId, createdAtMillis)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_stock_movements_shopId_sourceType_sourceId ON stock_movements(shopId, sourceType, sourceId)")

                db.execSQL("""
                    CREATE TABLE IF NOT EXISTS customer_ledger (
                        id TEXT NOT NULL PRIMARY KEY,
                        shopId TEXT NOT NULL,
                        customerId TEXT NOT NULL,
                        sourceType TEXT NOT NULL,
                        sourceId TEXT NOT NULL,
                        entryType TEXT NOT NULL,
                        currencyCode TEXT NOT NULL,
                        debitMinor INTEGER NOT NULL,
                        creditMinor INTEGER NOT NULL,
                        createdAtMillis INTEGER NOT NULL,
                        createdByUid TEXT NOT NULL
                    )
                """.trimIndent())
                db.execSQL("CREATE INDEX IF NOT EXISTS index_customer_ledger_shopId_customerId_createdAtMillis ON customer_ledger(shopId, customerId, createdAtMillis)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_customer_ledger_shopId_sourceType_sourceId ON customer_ledger(shopId, sourceType, sourceId)")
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
                    .addMigrations(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5)
                    .build()
                    .also { instance = it }
            }
    }
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val authRepository = NativeAuthRepository(applicationContext)
        setContent {
            val database = remember { AkSaleDatabase.get(this) }
            NativeAppRoot(
                database = database,
                repository = ProductRepository(database),
                authRepository = authRepository
            )
        }
    }
}

@Composable
private fun NativeAppRoot(
    database: AkSaleDatabase,
    repository: ProductRepository,
    authRepository: NativeAuthRepository
) {
    var session by remember { mutableStateOf<NativeShopSession?>(null) }
    var checkingSession by remember { mutableStateOf(authRepository.setupState.configured) }
    var authMessage by remember { mutableStateOf(authRepository.setupState.message) }
    var signingIn by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(authRepository) {
        if (authRepository.setupState.configured) {
            checkingSession = true
            try {
                session = authRepository.restoreSession()
                if (session != null) authMessage = "Signed-in shop session restored."
            } catch (error: Exception) {
                authMessage = error.message ?: "Could not restore the account session."
            } finally {
                checkingSession = false
            }
        }
    }

    AkSaleTheme {
        when {
            checkingSession -> Surface(Modifier.fillMaxSize()) {
                Column(
                    Modifier.fillMaxSize().padding(24.dp),
                    verticalArrangement = Arrangement.Center
                ) {
                    CircularProgressIndicator()
                    Text("Checking verified shop access…", modifier = Modifier.padding(top = 12.dp))
                }
            }
            session != null -> NativeCatalogScreen(
                database = database,
                dao = database.products(),
                repository = repository,
                session = session!!,
                authRepository = authRepository,
                onSignOut = {
                    scope.launch {
                        signingIn = true
                        try {
                            authRepository.signOut()
                            session = null
                            authMessage = "Signed out."
                        } catch (error: Exception) {
                            authMessage = error.message ?: "Sign out failed."
                        } finally {
                            signingIn = false
                        }
                    }
                },
                signingOut = signingIn
            )
            else -> NativeLoginScreen(
                authRepository = authRepository,
                initialMessage = authMessage,
                busy = signingIn,
                onRestoreSession = {
                    scope.launch {
                        signingIn = true
                        authMessage = "Rechecking saved Google / Merchant Code session…"
                        try {
                            session = authRepository.restoreSession()
                            authMessage = if (session != null) {
                                "Verified saved session."
                            } else {
                                "No saved verified session. Sign in with Google or Merchant Code."
                            }
                        } catch (error: Exception) {
                            authMessage = error.message ?: "Could not verify the saved session."
                        } finally {
                            signingIn = false
                        }
                    }
                },
                onGoogleSignIn = { activity ->
                    scope.launch {
                        signingIn = true
                        authMessage = "Verifying Google account and shop license…"
                        try {
                            session = authRepository.signInWithGoogle(activity)
                            authMessage = "Verified shop access."
                        } catch (error: Exception) {
                            authMessage = error.message ?: "Google sign-in failed."
                        } finally {
                            signingIn = false
                        }
                    }
                },
                onMerchantSignIn = { code, password ->
                    scope.launch {
                        signingIn = true
                        authMessage = "Checking Merchant Code, password and staff permission…"
                        try {
                            session = authRepository.signInWithMerchantCode(code, password)
                            authMessage = "Verified Merchant Code staff access."
                        } catch (error: Exception) {
                            authMessage = error.message ?: "Merchant Code sign-in failed."
                        } finally {
                            signingIn = false
                        }
                    }
                }
            )
        }
    }
}

private val AkNavy = Color(0xFF123B63)
private val AkBlue = Color(0xFF1E5B91)
private val AkGold = Color(0xFFD6A73A)
private val AkCanvas = Color(0xFFF2F6FA)

@Composable
private fun AkSaleTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = AkBlue,
            onPrimary = Color.White,
            secondary = AkGold,
            onSecondary = AkNavy,
            background = AkCanvas,
            onBackground = AkNavy,
            surface = Color.White,
            onSurface = AkNavy,
            surfaceVariant = Color(0xFFE6EDF4),
            onSurfaceVariant = Color(0xFF43576B),
            error = Color(0xFFB3261E)
        ),
        content = content
    )
}

@Composable
private fun NativeLoginScreen(
    authRepository: NativeAuthRepository,
    initialMessage: String,
    busy: Boolean,
    onRestoreSession: () -> Unit,
    onGoogleSignIn: (Activity) -> Unit,
    onMerchantSignIn: (String, String) -> Unit
) {
    var code by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var message by remember(initialMessage) { mutableStateOf(initialMessage) }
    val context = LocalContext.current
    val activity = context as? Activity

    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 28.dp),
            verticalArrangement = Arrangement.Center
        ) {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(26.dp),
                colors = CardDefaults.cardColors(containerColor = Color.White),
                elevation = CardDefaults.cardElevation(defaultElevation = 5.dp)
            ) {
                Column(
                    Modifier.fillMaxWidth().padding(22.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier.size(62.dp),
                            contentAlignment = androidx.compose.ui.Alignment.Center
                        ) {
                            Surface(
                                modifier = Modifier.fillMaxSize(),
                                shape = CircleShape,
                                color = AkNavy
                            ) {}
                            Text(
                                "AK",
                                color = AkGold,
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.ExtraBold
                            )
                        }
                        Spacer(Modifier.width(14.dp))
                        Column {
                            Text(
                                "AK SALE",
                                style = MaterialTheme.typography.labelLarge,
                                color = AkGold,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                "Professional",
                                style = MaterialTheme.typography.headlineSmall,
                                color = AkNavy,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                "ကုန်မာနှင့် လျှပ်စစ်ပစ္စည်း အရောင်းစနစ်",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    HorizontalDivider(color = Color(0xFFE4EAF0))
                    Text(
                        "အကောင့်ဝင်ရန်",
                        style = MaterialTheme.typography.titleLarge,
                        color = AkNavy,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        "ဆိုင်ရှင်၊ ပလက်ဖောင်းပိုင်ရှင်နှင့် ဖိတ်ကြားထားသော ဝန်ထမ်းများ",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )

                    if (!authRepository.setupState.configured) {
                        Text(
                            authRepository.setupState.message,
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodyMedium
                        )
                        Text(
                            "Firebase ချိတ်ဆက်မှု မပြည့်စုံသေးသောကြောင့် Login ကို လုံခြုံရေးအရ ပိတ်ထားသည်။",
                            style = MaterialTheme.typography.bodySmall
                        )
                    } else {
                        Button(
                            enabled = !busy && authRepository.googleSignInConfigured && activity != null,
                            onClick = { activity?.let(onGoogleSignIn) },
                            modifier = Modifier.fillMaxWidth().height(54.dp),
                            shape = RoundedCornerShape(16.dp)
                        ) {
                            Text("Google ဖြင့် ဝင်မည်", fontWeight = FontWeight.Bold)
                        }
                        if (!authRepository.googleSignInConfigured) {
                            Text(
                                "Google OAuth Web Client ID နှင့် Firebase SHA certificate ကို စစ်ဆေးရန်လိုသည်။",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.error
                            )
                        }
                        if (authRepository.currentUserExists()) {
                            OutlinedButton(
                                enabled = !busy,
                                onClick = onRestoreSession,
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(16.dp)
                            ) {
                                Text("သိမ်းထားသော Login ကို ပြန်စစ်မည်")
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically
                        ) {
                            HorizontalDivider(Modifier.weight(1f), color = Color(0xFFE4EAF0))
                            Text("  သို့မဟုတ်  ", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelSmall)
                            HorizontalDivider(Modifier.weight(1f), color = Color(0xFFE4EAF0))
                        }
                        Text(
                            "ဝန်ထမ်း Merchant Code Login",
                            style = MaterialTheme.typography.titleMedium,
                            color = AkNavy,
                            fontWeight = FontWeight.Bold
                        )
                        OutlinedTextField(
                            value = code,
                            onValueChange = { code = it.filter { ch -> ch.isLetterOrDigit() && ch.code < 128 }.uppercase().take(12) },
                            label = { Text("Merchant Code (12 လုံး)") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            enabled = !busy,
                            shape = RoundedCornerShape(14.dp)
                        )
                        OutlinedTextField(
                            value = password,
                            onValueChange = { password = it },
                            label = { Text("ဝန်ထမ်း Password") },
                            modifier = Modifier.fillMaxWidth(),
                            singleLine = true,
                            enabled = !busy,
                            visualTransformation = androidx.compose.ui.text.input.PasswordVisualTransformation(),
                            shape = RoundedCornerShape(14.dp)
                        )
                        Button(
                            enabled = !busy && code.length == 12 && code.all { it in '0'..'9' || it in 'A'..'F' } && password.length in 8..128,
                            onClick = { onMerchantSignIn(code, password) },
                            modifier = Modifier.fillMaxWidth().height(52.dp),
                            shape = RoundedCornerShape(14.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = AkNavy)
                        ) {
                            Text("Merchant Code ဖြင့် ဝင်မည်", fontWeight = FontWeight.Bold)
                        }
                    }

                    if (busy) {
                        LinearProgressIndicator(
                            Modifier.fillMaxWidth(),
                            color = AkGold,
                            trackColor = Color(0xFFE6EDF4)
                        )
                    }
                    if (message.isNotBlank()) {
                        Surface(
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(12.dp),
                            color = if (message.contains("fail", true) ||
                                message.contains("error", true) ||
                                message.contains("No credentials", true) ||
                                message.contains("မရ", true)
                            ) Color(0xFFFFF0EF) else Color(0xFFEAF2F8)
                        ) {
                            Text(
                                message,
                                modifier = Modifier.padding(12.dp),
                                style = MaterialTheme.typography.bodySmall,
                                color = if (message.contains("fail", true) ||
                                    message.contains("error", true) ||
                                    message.contains("No credentials", true)
                                ) MaterialTheme.colorScheme.error else AkNavy
                            )
                        }
                    }
                    Text(
                        "AK SALE PROFESSIONAL  •  MMK  •  Offline-first POS",
                        modifier = Modifier.fillMaxWidth(),
                        textAlign = TextAlign.Center,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
        }
    }
}

@Composable
private fun NativeCatalogScreen(
    database: AkSaleDatabase,
    dao: ProductDao,
    repository: ProductRepository,
    session: NativeShopSession,
    authRepository: NativeAuthRepository,
    onSignOut: () -> Unit,
    signingOut: Boolean
) {
    var query by remember { mutableStateOf("") }
    var debouncedQuery by remember { mutableStateOf("") }
    var showArchived by remember { mutableStateOf(false) }
    var editorProduct by remember { mutableStateOf<ProductEntity?>(null) }
    var showEditor by remember { mutableStateOf(false) }
    var showStaffManager by remember { mutableStateOf(false) }
    var showCheckout by remember { mutableStateOf(false) }
    var receiptToPrint by remember { mutableStateOf<SaleCommitResult?>(null) }
    var syncBusy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("Cloud sync is ready to check account access.") }
    val scope = rememberCoroutineScope()

    LaunchedEffect(query) {
        delay(140)
        debouncedQuery = query.trim()
    }

    val productsFlow = remember(debouncedQuery, showArchived, dao) {
        dao.observeSearch(session.shopId, debouncedQuery, showArchived)
    }
    val products by productsFlow.collectAsState(initial = emptyList())
    val activeCount by dao.observeActiveCount(session.shopId).collectAsState(initial = 0)
    val pendingSyncCount by repository.observePendingCount(session.shopId).collectAsState(initial = 0)
    val canManageProducts = session.role in setOf(
        NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER
    )

    suspend fun runCloudSync() {
        if (syncBusy) return
        syncBusy = true
        try {
            val result = authRepository.syncProductCatalog(database, session)
            val inventorySync = authRepository.syncPendingInventory(database, session)
            val pendingAfterSales = database.syncOutbox().pendingCount(session.shopId)
            message = "Cloud sync complete · products uploaded " + result.uploaded + " · downloaded " + result.downloaded + " · stock adjustments synced " + inventorySync.second + " · sales synced " + inventorySync.first + " · SKU conflicts " + result.conflicts + " · pending " + pendingAfterSales
        } catch (error: Exception) {
            message = "Cloud sync failed: " + (error.message ?: error.javaClass.simpleName)
        } finally {
            syncBusy = false
        }
    }

    LaunchedEffect(session.shopId) { runCloudSync() }

    MaterialTheme {
        Scaffold { padding ->
            Column(
                Modifier.fillMaxSize().padding(padding).padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(9.dp)
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = androidx.compose.ui.Alignment.CenterVertically
                ) {
                    Column(Modifier.weight(1f)) {
                        Text("AK Sale Professional", style = MaterialTheme.typography.headlineSmall)
                        Text("Shop: ${session.shopId} · Role: ${session.role.name}", style = MaterialTheme.typography.labelSmall)
                    }
                    Column(horizontalAlignment = androidx.compose.ui.Alignment.End) {
                        if (session.role == NativeShopRole.OWNER) {
                            TextButton(onClick = { showStaffManager = true }) { Text("Staff accounts") }
                        }
                        TextButton(onClick = onSignOut, enabled = !signingOut) { Text("Sign out") }
                    }
                }
                Text("NATIVE DATA · Active products: $activeCount · Pending cloud sync: $pendingSyncCount")
                Text("Offline changes stay on this device and are queued for the next successful sync.", style = MaterialTheme.typography.labelSmall)
                if (NativeShopAccessPolicy.canCreate(session.role, "sales")) {
                    Button(onClick = { showCheckout = true }, modifier = Modifier.fillMaxWidth()) {
                        Text("New Sale / Checkout")
                    }
                }
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    label = { Text("Search name / SKU / barcode / category") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                        enabled = !syncBusy,
                        onClick = { scope.launch { runCloudSync() } }
                    ) { Text(if (syncBusy) "Syncing…" else "Sync now") }
                    if (canManageProducts) {
                        Button(onClick = {
                            editorProduct = null
                            showEditor = true
                        }, modifier = Modifier.weight(1f)) { Text("Add product") }
                        OutlinedButton(onClick = { showArchived = !showArchived }) {
                            Text(if (showArchived) "Active items" else "Archived")
                        }
                    } else {
                        Text("Read-only product catalog for this staff role.")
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
                                        if (canManageProducts) {
                                            TextButton(onClick = {
                                                editorProduct = item
                                                showEditor = true
                                            }) { Text("Edit") }
                                            TextButton(onClick = {
                                                scope.launch {
                                                    repository.setArchived(item.id, session.shopId, true)
                                                    message = "Product archived. It remains recoverable."
                                                }
                                            }) { Text("Archive") }
                                        }
                                    } else {
                                        TextButton(onClick = {
                                            scope.launch {
                                                repository.setArchived(item.id, session.shopId, false)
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

    if (showCheckout) {
        NativeCheckoutDialog(
            products = products,
            session = session,
            onDismiss = { showCheckout = false },
            onSaved = { result ->
                message = "Sale ${result.sale.receiptNumber} saved locally. Status: ${result.sale.status}."
                receiptToPrint = result
                showCheckout = false
            }
        )
    }

    receiptToPrint?.let { result ->
        NativeReceiptPrintDialog(
            session = session,
            result = result,
            onDismiss = { receiptToPrint = null },
            onMessage = { message = it }
        )
    }

    if (showStaffManager) {
        NativeStaffManagerDialog(
            authRepository = authRepository,
            onDismiss = { showStaffManager = false }
        )
    }

    if (showEditor) {
        ProductEditorDialog(
            product = editorProduct,
            shopId = session.shopId,
            canViewCost = session.role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER),
            onDismiss = { showEditor = false },
            onSave = { edited ->
                scope.launch {
                    try {
                        repository.saveProduct(
                            edited,
                            isNew = editorProduct == null,
                            syncCost = canManageProducts
                        )
                        message = "Product saved locally; cloud sync is queued."
                        showEditor = false
                    } catch (error: Exception) {
                        message = "Save failed. Check duplicate SKU and required values."
                    }
                }
            }
        )
    }
}

private data class NativeCheckoutCartRow(
    val product: ProductEntity,
    val quantityMilli: Long
)

@Composable
private fun NativeCheckoutDialog(
    products: List<ProductEntity>,
    session: NativeShopSession,
    onDismiss: () -> Unit,
    onSaved: (SaleCommitResult) -> Unit
) {
    val context = LocalContext.current
    val database = remember(context) { AkSaleDatabase.get(context) }
    val repository = remember(database) { SaleRepository(database) }
    val scope = rememberCoroutineScope()
    var cart by remember { mutableStateOf<List<NativeCheckoutCartRow>>(emptyList()) }
    var priceType by remember { mutableStateOf("RETAIL") }
    var tenderType by remember { mutableStateOf("CASH") }
    var receivedText by remember { mutableStateOf("") }
    var discountText by remember { mutableStateOf("") }
    var customerId by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var checkoutOperationId by rememberSaveable { mutableStateOf(UUID.randomUUID().toString()) }

    val currency = cart.firstOrNull()?.product?.currencyCode ?: "MMK"
    val subtotalMinor = runCatching {
        cart.fold(0L) { total, row ->
            val price = if (priceType == "WHOLESALE") row.product.wholesalePriceMinor
                else row.product.retailPriceMinor
            val line = BigDecimal.valueOf(row.quantityMilli)
                .multiply(BigDecimal.valueOf(price))
                .divide(BigDecimal.valueOf(1000L), 0, RoundingMode.HALF_UP)
                .longValueExact()
            Math.addExact(total, line)
        }
    }.getOrNull()
    val discountMinor = if (discountText.isBlank()) 0L else parseMoneyMinor(discountText, currency)
    val totalMinor = if (subtotalMinor != null && discountMinor != null && discountMinor <= subtotalMinor) {
        subtotalMinor - discountMinor
    } else null

    LaunchedEffect(totalMinor, currency) {
        if (totalMinor != null) receivedText = formatMoneyMinor(totalMinor, currency)
    }

    fun addProduct(product: ProductEntity) {
        if (cart.isNotEmpty() && cart.first().product.currencyCode != product.currencyCode) {
            message = "ငွေကြေးမတူသော ပစ္စည်းများကို ဘောင်ချာတစ်ခုထဲ မရောပါနှင့်။"
            return
        }
        val existing = cart.firstOrNull { it.product.id == product.id }
        cart = if (existing == null) {
            cart + NativeCheckoutCartRow(product, 1000L)
        } else {
            cart.map { row ->
                if (row.product.id == product.id) row.copy(quantityMilli = Math.addExact(row.quantityMilli, 1000L))
                else row
            }
        }
        message = ""
    }

    Dialog(
        onDismissRequest = { if (!busy) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(0.97f).heightIn(max = 760.dp),
            shape = MaterialTheme.shapes.large,
            tonalElevation = 7.dp
        ) {
            Column(
                Modifier.padding(14.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text("New Sale / Checkout", style = MaterialTheme.typography.titleLarge)
                Text("Shop: ${session.shopId} · Currency: ${currency}", style = MaterialTheme.typography.labelSmall)
                if (session.role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = priceType == "RETAIL",
                            onClick = { priceType = "RETAIL" },
                            label = { Text("Retail") }
                        )
                        FilterChip(
                            selected = priceType == "WHOLESALE",
                            onClick = { priceType = "WHOLESALE" },
                            label = { Text("Wholesale") }
                        )
                    }
                }
                Text("Products (use catalog search before opening checkout)", style = MaterialTheme.typography.titleMedium)
                products.filter { !it.archived }.take(20).forEach { product ->
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(product.name, style = MaterialTheme.typography.bodyMedium)
                            val price = if (priceType == "WHOLESALE") product.wholesalePriceMinor else product.retailPriceMinor
                            Text(
                                "${product.sku} · Stock ${formatMilli(product.stockMilli)} ${product.unit} · ${formatMoneyMinor(price, product.currencyCode)}",
                                style = MaterialTheme.typography.labelSmall
                            )
                        }
                        TextButton(enabled = product.stockMilli > 0L && !busy, onClick = { addProduct(product) }) {
                            Text("Add")
                        }
                    }
                    HorizontalDivider()
                }

                Text("Cart · ${cart.size} item(s)", style = MaterialTheme.typography.titleMedium)
                cart.forEach { row ->
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = androidx.compose.ui.Alignment.CenterVertically
                    ) {
                        Column(Modifier.weight(1f)) {
                            val price = if (priceType == "WHOLESALE") row.product.wholesalePriceMinor else row.product.retailPriceMinor
                            Text(row.product.name)
                            Text("${formatMoneyMinor(price, row.product.currencyCode)} × ${formatMilli(row.quantityMilli)}", style = MaterialTheme.typography.labelSmall)
                        }
                        Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                            TextButton(onClick = {
                                cart = cart.mapNotNull { item ->
                                    if (item.product.id != row.product.id) item
                                    else if (item.quantityMilli <= 1000L) null
                                    else item.copy(quantityMilli = item.quantityMilli - 1000L)
                                }
                            }) { Text("−") }
                            Text(formatMilli(row.quantityMilli))
                            TextButton(onClick = {
                                cart = cart.map { item ->
                                    if (item.product.id == row.product.id) item.copy(quantityMilli = Math.addExact(item.quantityMilli, 1000L))
                                    else item
                                }
                            }) { Text("+") }
                        }
                    }
                }
                if (cart.isEmpty()) Text("Checkout မလုပ်မီ ပစ္စည်းထည့်ပါ။")
                if (session.role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER)) {
                    OutlinedTextField(
                        value = discountText,
                        onValueChange = { discountText = it },
                        label = { Text("Discount (${currency})") },
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )
                }
                Text("Subtotal: ${subtotalMinor?.let { formatMoneyMinor(it, currency) } ?: "—"} ${currency}")
                Text("Total: ${totalMinor?.let { formatMoneyMinor(it, currency) } ?: "—"} ${currency}", style = MaterialTheme.typography.titleMedium)
                Text("Payment method", style = MaterialTheme.typography.titleSmall)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("CASH", "BANK_TRANSFER", "MOBILE_WALLET").forEach { method ->
                        FilterChip(
                            selected = tenderType == method,
                            onClick = { tenderType = method },
                            label = { Text(when (method) {
                                "CASH" -> "Cash"
                                "BANK_TRANSFER" -> "Transfer"
                                else -> "Mobile wallet"
                            }) }
                        )
                    }
                }
                OutlinedTextField(
                    value = receivedText,
                    onValueChange = { receivedText = it },
                    label = { Text("Received amount (${currency}); 0 = credit") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                OutlinedTextField(
                    value = customerId,
                    onValueChange = { customerId = it },
                    label = { Text("Customer ID (required for unpaid balance)") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                if (message.isNotBlank()) {
                    Text(message, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(enabled = !busy, onClick = onDismiss) { Text("Cancel") }
                    Button(
                        enabled = !busy && cart.isNotEmpty() && totalMinor != null &&
                            (discountText.isBlank() || discountMinor != null) &&
                            parseMoneyMinor(receivedText.ifBlank { "0" }, currency) != null,
                        onClick = {
                            if (totalMinor == null) return@Button
                            val received = parseMoneyMinor(receivedText.ifBlank { "0" }, currency) ?: return@Button
                            val discount = discountMinor ?: 0L
                            val payments = if (received > 0L) listOf(SalePaymentInput(tenderType, received)) else emptyList()
                            busy = true
                            message = "Saving sale locally…"
                            scope.launch {
                                try {
                                    val result = repository.commitSale(
                                        shopId = session.shopId,
                                        createdByUid = session.uid,
                                        role = session.role,
                                        currencyCode = currency,
                                        cartLines = cart.map { row ->
                                            SaleCartLineInput(
                                                productId = row.product.id,
                                                quantityMilli = row.quantityMilli,
                                                unitPriceMinor = if (priceType == "WHOLESALE") row.product.wholesalePriceMinor else row.product.retailPriceMinor,
                                                priceType = priceType
                                            )
                                        },
                                        paymentInputs = payments,
                                        discountMinor = discount,
                                        customerId = customerId,
                                        saleId = checkoutOperationId
                                    )
                                    onSaved(result)
                                } catch (error: Exception) {
                                    busy = false
                                    message = error.message ?: "Sale could not be saved."
                                }
                            }
                        }
                    ) { Text(if (busy) "Saving…" else "Confirm Sale") }
                }
                Text(
                    "မှတ်ချက်: Sale ကို ဖုန်းထဲတွင် သိမ်းမည်။ Sales cloud sync၊ receipt PDF နှင့် printer များ မချိတ်ဆက်ရသေးပါ။",
                    style = MaterialTheme.typography.labelSmall
                )
            }
        }
    }
}

@Composable
private fun NativeStaffManagerDialog(
    authRepository: NativeAuthRepository,
    onDismiss: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var members by remember { mutableStateOf<List<MerchantStaffMember>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }
    var role by remember { mutableStateOf("cashier") }
    var password by remember { mutableStateOf("") }
    var roleMenu by remember { mutableStateOf(false) }
    var newCode by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf("ဝန်ထမ်းအများဆုံး ၃ ဦး၊ Role တစ်မျိုးစီတစ်ဦးသာ။") }

    fun reload() {
        scope.launch {
            loading = true
            try {
                members = authRepository.listMerchantStaff()
                message = "Worker မှ အကောင့်စာရင်းကို အတည်ပြုပြီးပါပြီ။"
            } catch (error: Exception) {
                message = error.message ?: "ဝန်ထမ်းစာရင်း ဖတ်မရပါ။"
            } finally {
                loading = false
            }
        }
    }

    LaunchedEffect(Unit) { reload() }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(0.96f).heightIn(max = 720.dp),
            shape = MaterialTheme.shapes.large,
            tonalElevation = 6.dp
        ) {
            Column(
                Modifier.padding(16.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(9.dp)
            ) {
                Text("ဝန်ထမ်းအကောင့်စီမံရန်", style = MaterialTheme.typography.titleLarge)
                Text("Merchant Code + Password · အများဆုံး ၃ ဦး · Manager / Cashier / Employee")
                if (newCode != null) {
                    ElevatedCard(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("ဝန်ထမ်းအသစ်အတွက် Code (တစ်ကြိမ်သာပြသမည်)", style = MaterialTheme.typography.titleSmall)
                            SelectionContainer {
                                Text(newCode!!, style = MaterialTheme.typography.headlineSmall)
                            }
                            Text("ဒီ Code နဲ့ Password ကို ဝန်ထမ်းထံ လုံခြုံစွာ ပေးပါ။ App ထဲမှာ ပြန်သိမ်းမထားပါ။", style = MaterialTheme.typography.bodySmall)
                            TextButton(onClick = { newCode = null }) { Text("Code ကို ဖျောက်ရန်") }
                        }
                    }
                }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it.take(80) },
                    label = { Text("ဝန်ထမ်းအမည်") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true
                )
                Box {
                    OutlinedTextField(
                        value = role,
                        onValueChange = {},
                        readOnly = true,
                        label = { Text("Role") },
                        modifier = Modifier.fillMaxWidth()
                    )
                    Box(
                        Modifier.matchParentSize().clickable { roleMenu = true }
                    )
                    DropdownMenu(expanded = roleMenu, onDismissRequest = { roleMenu = false }) {
                        listOf("manager", "cashier", "employee").forEach { choice ->
                            DropdownMenuItem(
                                text = { Text(choice.uppercase()) },
                                onClick = { role = choice; roleMenu = false }
                            )
                        }
                    }
                }
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = { Text("ဝန်ထမ်း Login Password (8–128 characters)") },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    visualTransformation = androidx.compose.ui.text.input.PasswordVisualTransformation()
                )
                Button(
                    enabled = !busy && name.trim().length >= 2 && password.length in 8..128,
                    onClick = {
                        scope.launch {
                            busy = true
                            newCode = null
                            try {
                                val created = authRepository.provisionMerchantStaff(name, role, password)
                                newCode = created.code
                                name = ""
                                password = ""
                                message = "အကောင့်ဖွင့်ပြီးပါပြီ။ Code ကို အခုတစ်ကြိမ်သာ ပြထားသည်။"
                                members = authRepository.listMerchantStaff()
                            } catch (error: Exception) {
                                message = error.message ?: "ဝန်ထမ်းအကောင့် ဖွင့်မရပါ။"
                            } finally {
                                busy = false
                            }
                        }
                    },
                    modifier = Modifier.fillMaxWidth()
                ) { Text("ဝန်ထမ်းအကောင့် ဖွင့်မည်") }

                HorizontalDivider()
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = androidx.compose.ui.Alignment.CenterVertically
                ) {
                    Text("လက်ရှိဝန်ထမ်းများ", style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = { reload() }, enabled = !loading && !busy) { Text("Refresh") }
                }
                if (loading) {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                } else if (members.isEmpty()) {
                    Text("Merchant Code ဝန်ထမ်းအကောင့် မရှိသေးပါ။", style = MaterialTheme.typography.bodySmall)
                } else {
                    members.forEach { member ->
                        ElevatedCard(Modifier.fillMaxWidth()) {
                            Row(
                                Modifier.fillMaxWidth().padding(10.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(member.name, style = MaterialTheme.typography.titleSmall)
                                    Text("${member.role.uppercase()} · ${member.status}", style = MaterialTheme.typography.bodySmall)
                                }
                                if (member.status == "active") {
                                    TextButton(
                                        enabled = !busy,
                                        onClick = {
                                            scope.launch {
                                                busy = true
                                                try {
                                                    authRepository.revokeMerchantStaff(member.uid)
                                                    message = "ဝန်ထမ်းအကောင့် ပိတ်လိုက်ပါပြီ။"
                                                    members = authRepository.listMerchantStaff()
                                                } catch (error: Exception) {
                                                    message = error.message ?: "အကောင့်ပိတ်မရပါ။"
                                                } finally {
                                                    busy = false
                                                }
                                            }
                                        }
                                    ) { Text("ပိတ်မည်") }
                                }
                            }
                        }
                    }
                }
                Text(message, style = MaterialTheme.typography.bodySmall)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TextButton(onClick = onDismiss) { Text("ပြီးပါပြီ") }
                }
            }
        }
    }
}

@Composable
private fun ProductEditorDialog(
    product: ProductEntity?,
    shopId: String,
    canViewCost: Boolean,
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
                if (canViewCost) {
                    OutlinedTextField(cost, { cost = it }, label = { Text("Purchase cost ($currencyCode) · owner/manager only") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                }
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
                        val c = if (canViewCost) parseMoneyMinor(cost, currencyCode) else (product?.costPriceMinor ?: 0L)
                        if (cleanName.isBlank() || cleanSku.isBlank()) {
                            error = "Product name and SKU are required."
                        } else if (qty == null || lowStockAlert == null || r == null || w == null || c == null || unit.isBlank()) {
                            error = "Enter valid stock, alert quantity and prices for $currencyCode."
                        } else {
                            onSave(
                                ProductEntity(
                                    id = product?.id ?: UUID.randomUUID().toString(),
                                    shopId = shopId,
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


@Composable
private fun NativeReceiptPrintDialog(
    session: NativeShopSession,
    result: SaleCommitResult,
    onDismiss: () -> Unit,
    onMessage: (String) -> Unit
) {
    val context = LocalContext.current
    var width by remember(result.sale.id) { mutableStateOf(ReceiptWidth.MM_58) }
    var printing by remember { mutableStateOf(false) }
    var printerHost by rememberSaveable(result.sale.id) { mutableStateOf("") }
    var printerPort by rememberSaveable(result.sale.id) { mutableStateOf("9100") }
    var bluetoothMac by rememberSaveable(result.sale.id) { mutableStateOf("") }
    var copies by rememberSaveable(result.sale.id) { mutableStateOf("1") }
    var cutAfter by rememberSaveable(result.sale.id) { mutableStateOf(false) }
    var receiptShopName by remember(session.shopId) { mutableStateOf(session.shopId) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(session.shopId) {
        receiptShopName = try {
            FirebaseFirestore.getInstance()
                .collection("licenses")
                .document(session.shopId)
                .get()
                .await()
                .getString("shopName")
                ?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: session.shopId
        } catch (_: Exception) {
            session.shopId
        }
    }
    val receipt = remember(result.sale.id, receiptShopName) {
        ReceiptData(
            shopName = receiptShopName,
            receiptNumber = result.sale.receiptNumber,
            dateText = java.text.SimpleDateFormat(
                "yyyy-MM-dd HH:mm",
                java.util.Locale.getDefault()
            ).format(java.util.Date(result.sale.createdAtMillis)),
            currencyCode = result.sale.currencyCode,
            lines = result.lines.map {
                ReceiptLine(it.nameSnapshot, it.quantityMilli, it.unitPriceMinor, it.lineTotalMinor)
            },
            subtotalMinor = result.sale.subtotalMinor,
            discountMinor = result.sale.discountMinor,
            totalMinor = result.sale.totalMinor,
            payments = result.payments.map {
                ReceiptPayment(it.tenderType, it.amountMinor, it.reference)
            },
            changeMinor = result.sale.changeMinor,
            balanceDueMinor = result.sale.balanceDueMinor,
            qrPayload = "AKSALE:${result.sale.shopId}:${result.sale.receiptNumber}",
            footer = "Thank you"
        )
    }
    val previewRows = remember(receipt, width) { ReceiptLayout.render(receipt, width) }

    suspend fun sendBluetoothReceipt() {
        val bitmap = try {
            ReceiptBitmapRenderer.render(receipt, width)
        } catch (error: Exception) {
            printing = false
            onMessage("Receipt render failed: " + (error.message ?: error.javaClass.simpleName))
            return
        }
        try {
            val copyCount = copies.toIntOrNull()?.takeIf { it in 1..5 }
                ?: throw IllegalArgumentException("Copies must be between 1 and 5.")
            var sent = 0
            repeat(copyCount) {
                sent += EscPosBluetoothPrinter.print(
                    context, bluetoothMac, bitmap, cutAfter = cutAfter
                )
            }
            onMessage("Bluetooth printer accepted " + sent + " bytes across " + copyCount + " copies for " + result.sale.receiptNumber + ".")
            onDismiss()
        } catch (error: Exception) {
            onMessage("Bluetooth print failed: " + (error.message ?: error.javaClass.simpleName))
            printing = false
        } finally {
            if (!bitmap.isRecycled) bitmap.recycle()
        }
    }
    val bluetoothPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) scope.launch { sendBluetoothReceipt() }
        else {
            printing = false
            onMessage("Bluetooth permission was denied.")
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Receipt · ${result.sale.receiptNumber}") },
        text = {
            Column(
                Modifier.fillMaxWidth().heightIn(max = 440.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text("Paper width")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = width == ReceiptWidth.MM_58,
                        onClick = { width = ReceiptWidth.MM_58 },
                        label = { Text("58mm") }
                    )
                    FilterChip(
                        selected = width == ReceiptWidth.MM_80,
                        onClick = { width = ReceiptWidth.MM_80 },
                        label = { Text("80mm") }
                    )
                }
                SelectionContainer {
                    Text(
                        previewRows.joinToString("\n") { it.trimEnd() },
                        style = MaterialTheme.typography.bodySmall
                    )
                }
                Text(
                    "Android system print service",
                    style = MaterialTheme.typography.labelLarge
                )
                Text(
                    "Use this for printers installed through Android Print Service.",
                    style = MaterialTheme.typography.bodySmall
                )
                OutlinedTextField(
                    value = printerHost,
                    onValueChange = { printerHost = it.trim() },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Wi-Fi printer IP / host") },
                    singleLine = true,
                    enabled = !printing
                )
                OutlinedTextField(
                    value = printerPort,
                    onValueChange = { printerPort = it.filter(Char::isDigit).take(5) },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("TCP port (usually 9100)") },
                    singleLine = true,
                    enabled = !printing
                )
                Text(
                    "Wi-Fi ESC/POS printer must be reachable on the same local network.",
                    style = MaterialTheme.typography.bodySmall
                )
                OutlinedTextField(
                    value = bluetoothMac,
                    onValueChange = { bluetoothMac = it.trim().uppercase() },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Paired Bluetooth printer MAC") },
                    placeholder = { Text("00:11:22:33:44:55") },
                    singleLine = true,
                    enabled = !printing
                )
                Text(
                    "Pair the ESC/POS printer in Android Bluetooth settings first.",
                    style = MaterialTheme.typography.bodySmall
                )
                OutlinedTextField(
                    value = copies,
                    onValueChange = { copies = it.filter(Char::isDigit).take(1) },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Copies (1–5)") },
                    singleLine = true,
                    enabled = !printing
                )
                Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                    Checkbox(checked = cutAfter, onCheckedChange = { cutAfter = it }, enabled = !printing)
                    Text("Auto-cut after each copy")
                }
            }
        },
        confirmButton = {
            Button(
                enabled = !printing,
                onClick = {
                    printing = true
                    try {
                        ReceiptPrintManager.print(context, receipt, width)
                        onMessage("Android print dialog opened for ${result.sale.receiptNumber}.")
                        onDismiss()
                    } catch (error: Exception) {
                        onMessage("Receipt print failed: " + (error.message ?: error.javaClass.simpleName))
                        printing = false
                    }
                }
            ) { Text(if (printing) "Opening…" else "Print receipt") }
        },
        dismissButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(
                    enabled = !printing && copies.toIntOrNull()?.let { it in 1..5 } == true &&
                        bluetoothMac.matches(Regex("(?i)^[0-9A-F]{2}(:[0-9A-F]{2}){5}$")),
                    onClick = {
                        printing = true
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                            context.checkSelfPermission(android.Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED
                        ) {
                            bluetoothPermissionLauncher.launch(android.Manifest.permission.BLUETOOTH_CONNECT)
                        } else {
                            scope.launch { sendBluetoothReceipt() }
                        }
                    }
                ) { Text("Bluetooth Print") }
                TextButton(
                    enabled = !printing && copies.toIntOrNull()?.let { it in 1..5 } == true &&
                        printerHost.isNotBlank() &&
                        (printerPort.toIntOrNull()?.let { it in 1..65535 } == true),
                    onClick = {
                        val port = printerPort.toIntOrNull()
                        if (port == null || port !in 1..65535 || printerHost.isBlank()) {
                            onMessage("Enter a valid printer IP/host and TCP port.")
                            return@TextButton
                        }
                        printing = true
                        scope.launch {
                            val bitmap = try {
                                ReceiptBitmapRenderer.render(receipt, width)
                            } catch (error: Exception) {
                                printing = false
                                onMessage("Receipt render failed: " + (error.message ?: error.javaClass.simpleName))
                                return@launch
                            }
                            try {
                                val copyCount = copies.toIntOrNull()?.takeIf { it in 1..5 }
                                    ?: throw IllegalArgumentException("Copies must be between 1 and 5.")
                                var sent = 0
                                repeat(copyCount) {
                                    sent += EscPosNetworkPrinter.print(
                                        host = printerHost,
                                        bitmap = bitmap,
                                        port = port,
                                        cutAfter = cutAfter
                                    )
                                }
                                onMessage("Wi-Fi printer accepted " + sent + " bytes across " + copyCount + " copies for " + result.sale.receiptNumber + ".")
                                onDismiss()
                            } catch (error: Exception) {
                                onMessage("Wi-Fi print failed: " + (error.message ?: error.javaClass.simpleName))
                                printing = false
                            } finally {
                                if (!bitmap.isRecycled) bitmap.recycle()
                            }
                        }
                    }
                ) { Text("Wi-Fi Print") }
                TextButton(onClick = onDismiss, enabled = !printing) { Text("Close") }
            }
        }
    )
}
