package com.aksale.nativeapp

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.room.*
import kotlinx.coroutines.launch

@Entity(tableName = "products", indices = [Index(value = ["sku"], unique = true), Index(value = ["barcode"])])
data class ProductEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val name: String,
    val sku: String,
    val barcode: String = "",
    val category: String = "",
    val stock: Double = 0.0,
    val retail: Double = 0.0,
    val wholesale: Double = 0.0
)

@Dao
interface ProductDao {
    @Query("""
        SELECT * FROM products
        WHERE :query = ''
           OR lower(name) LIKE '%' || lower(:query) || '%'
           OR lower(sku) LIKE '%' || lower(:query) || '%'
           OR lower(barcode) LIKE '%' || lower(:query) || '%'
           OR lower(category) LIKE '%' || lower(:query) || '%'
        ORDER BY name COLLATE NOCASE LIMIT 200
    """)
    suspend fun search(query: String): List<ProductEntity>
    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insert(product: ProductEntity)
    @Query("SELECT COUNT(*) FROM products")
    suspend fun count(): Int
}

@Database(entities = [ProductEntity::class], version = 1, exportSchema = false)
abstract class AkSaleDatabase : RoomDatabase() {
    abstract fun products(): ProductDao
    companion object {
        @Volatile private var instance: AkSaleDatabase? = null
        fun get(context: android.content.Context): AkSaleDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(context.applicationContext, AkSaleDatabase::class.java, "ak-sale-native.db")
                    .build().also { instance = it }
            }
    }
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { NativeCatalogScreen(AkSaleDatabase.get(this).products()) }
    }
}

@Composable
private fun NativeCatalogScreen(dao: ProductDao) {
    var query by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    var sku by remember { mutableStateOf("") }
    var products by remember { mutableStateOf(emptyList<ProductEntity>()) }
    var count by remember { mutableIntStateOf(0) }
    var message by remember { mutableStateOf("Offline local database ready") }
    val scope = rememberCoroutineScope()

    fun refresh() {
        scope.launch { products = dao.search(query.trim()); count = dao.count() }
    }
    LaunchedEffect(query) { refresh() }

    MaterialTheme {
        Scaffold { padding ->
            Column(Modifier.fillMaxSize().padding(padding).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("AK Sale — Native Android", style = MaterialTheme.typography.headlineSmall)
                Text("Local-first product catalog · $count saved items")
                OutlinedTextField(query, { query = it }, label = { Text("Search name / SKU / barcode / category") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                OutlinedTextField(name, { name = it }, label = { Text("Product name") }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(sku, { sku = it }, label = { Text("Unique SKU") }, modifier = Modifier.fillMaxWidth())
                Button(onClick = {
                    val cleanName = name.trim(); val cleanSku = sku.trim()
                    if (cleanName.isBlank() || cleanSku.isBlank()) message = "Product name and SKU are required."
                    else scope.launch {
                        try {
                            dao.insert(ProductEntity(name = cleanName, sku = cleanSku))
                            name = ""; sku = ""; message = "Product saved on this device."
                            products = dao.search(query.trim()); count = dao.count()
                        } catch (_: Exception) {
                            message = "Could not save. Check whether this SKU already exists."
                        }
                    }
                }, modifier = Modifier.fillMaxWidth()) { Text("Save product locally") }
                Text(message, style = MaterialTheme.typography.bodySmall)
                HorizontalDivider()
                LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(products, key = { it.id }) { item ->
                        ElevatedCard(Modifier.fillMaxWidth()) {
                            Column(Modifier.padding(12.dp)) {
                                Text(item.name, style = MaterialTheme.typography.titleMedium)
                                Text("SKU: ${item.sku}  ·  Stock: ${item.stock}")
                            }
                        }
                    }
                }
            }
        }
    }
}
