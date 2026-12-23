package com.aksale.nativeapp

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import kotlinx.coroutines.flow.Flow
import org.json.JSONObject
import java.util.UUID

@Entity(
    tableName = "sync_outbox",
    indices = [Index(value = ["shopId", "status", "createdAtMillis"])]
)
data class SyncOutboxEntity(
    @PrimaryKey val operationId: String = UUID.randomUUID().toString(),
    val shopId: String,
    val entityType: String,
    val entityId: String,
    val operationType: String,
    val payloadJson: String,
    val status: String = "PENDING",
    val attempts: Int = 0,
    val createdAtMillis: Long = System.currentTimeMillis(),
    val lastError: String? = null
)

@Dao
/** Queue rows are committed in the same Room transaction as their local business records. */
interface SyncOutboxDao {
    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun enqueue(operation: SyncOutboxEntity)

    @Query("""
        SELECT * FROM sync_outbox
        WHERE shopId = :shopId AND status IN ('PENDING', 'RETRY')
        ORDER BY rowid ASC
        LIMIT :limit
    """)
    suspend fun pendingBatch(shopId: String, limit: Int): List<SyncOutboxEntity>

    @Query("""
        SELECT * FROM sync_outbox
        WHERE shopId = :shopId
          AND entityType IN (:entityTypes)
          AND status IN ('PENDING', 'RETRY')
        ORDER BY rowid ASC
        LIMIT :limit
    """)
    suspend fun pendingBatchForTypes(
        shopId: String,
        entityTypes: List<String>,
        limit: Int
    ): List<SyncOutboxEntity>

    @Query("""
        SELECT COUNT(*) FROM sync_outbox
        WHERE shopId = :shopId AND status IN ('PENDING', 'RETRY')
    """)
    fun observePendingCount(shopId: String): Flow<Int>

    @Query("""
        SELECT COUNT(*) FROM sync_outbox
        WHERE shopId = :shopId AND status IN ('PENDING', 'RETRY')
    """)
    suspend fun pendingCount(shopId: String): Int

    @Query("UPDATE sync_outbox SET status = 'SYNCED', lastError = NULL WHERE operationId = :operationId")
    suspend fun markSynced(operationId: String): Int

    @Query("""
        UPDATE sync_outbox
        SET status = 'RETRY', attempts = attempts + 1, lastError = :error
        WHERE operationId = :operationId
    """)
    suspend fun markRetry(operationId: String, error: String): Int

    @Query("""
        UPDATE sync_outbox
        SET status = 'SYNCED', lastError = NULL
        WHERE shopId = :shopId AND entityType = :entityType AND entityId = :entityId
    """)
    suspend fun markEntitySynced(shopId: String, entityType: String, entityId: String): Int


    @Query("""
        SELECT * FROM sync_outbox
        WHERE operationId = :operationId
        LIMIT 1
    """)
    suspend fun findById(operationId: String): SyncOutboxEntity?
}

internal fun ProductEntity.toProductCostSyncPayload(): String {
    val divisor = if (currencyCode == "CNY") 100.0 else 1.0
    val cost = costPriceMinor / divisor
    return JSONObject()
        .put("id", id)
        .put("shopId", shopId)
        .put("cost", cost)
        .put("currencyCode", currencyCode)
        .put("updatedAtMillis", updatedAtMillis)
        .toString()
}

internal fun ProductEntity.toSyncPayload(): String {
    val factor = if (currencyCode == "CNY") 100.0 else 1.0
    val retail = if (currencyCode == "CNY") retailPriceMinor / factor else retailPriceMinor
    val wholesale = if (currencyCode == "CNY") wholesalePriceMinor / factor else wholesalePriceMinor
    return JSONObject()
        .put("id", id)
        .put("shopId", shopId)
        .put("name", name)
        .put("sku", sku)
        .put("barcode", barcode)
        .put("category", category)
        .put("unit", unit)
        .put("stock", stockMilli / 1000.0)
        .put("alert", alertMilli / 1000.0)
        .put("currencyCode", currencyCode)
        .put("retail", retail)
        .put("wholesale", wholesale)
        .put("imageUrl", imageUrl)
        .put("archived", archived)
        .put("updatedAtMillis", updatedAtMillis)
        .toString()
}
