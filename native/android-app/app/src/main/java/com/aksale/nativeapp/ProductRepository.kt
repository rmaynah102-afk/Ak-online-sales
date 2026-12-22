package com.aksale.nativeapp

import androidx.room.withTransaction
import kotlinx.coroutines.flow.Flow
import org.json.JSONObject

class ProductRepository(private val database: AkSaleDatabase) {
    private val products = database.products()
    private val outbox = database.syncOutbox()

    fun observePendingCount(shopId: String): Flow<Int> =
        outbox.observePendingCount(shopId)

    suspend fun saveProduct(product: ProductEntity, isNew: Boolean) {
        database.withTransaction {
            if (isNew) {
                products.insert(product)
            } else {
                val changed = products.update(product)
                check(changed == 1) { "Product was not found in this shop." }
            }

            outbox.enqueue(
                SyncOutboxEntity(
                    shopId = product.shopId,
                    entityType = "product",
                    entityId = product.id,
                    operationType = "UPSERT",
                    payloadJson = product.toSyncPayload(),
                    createdAtMillis = System.currentTimeMillis()
                )
            )
        }
    }

    suspend fun setArchived(
        productId: String,
        shopId: String,
        archived: Boolean,
        updatedAtMillis: Long = System.currentTimeMillis()
    ) {
        database.withTransaction {
            val changed = products.setArchived(productId, shopId, archived, updatedAtMillis)
            check(changed == 1) { "Product was not found in this shop." }

            val payload = JSONObject()
                .put("id", productId)
                .put("shopId", shopId)
                .put("archived", archived)
                .put("updatedAtMillis", updatedAtMillis)
                .toString()

            outbox.enqueue(
                SyncOutboxEntity(
                    shopId = shopId,
                    entityType = "product",
                    entityId = productId,
                    operationType = if (archived) "ARCHIVE" else "RESTORE",
                    payloadJson = payload,
                    createdAtMillis = System.currentTimeMillis()
                )
            )
        }
    }
}
