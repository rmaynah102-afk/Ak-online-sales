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
        require(product.shopId.isNotBlank()) { "Shop ID is required." }
        require(product.name.isNotBlank()) { "Product name is required." }
        require(product.sku.isNotBlank()) { "Product SKU is required." }
        require(product.unit.isNotBlank()) { "Product unit is required." }
        require(product.stockMilli >= 0) { "Stock cannot be negative." }
        require(product.retailPriceMinor >= 0) { "Retail price cannot be negative." }
        require(product.wholesalePriceMinor >= 0) { "Wholesale price cannot be negative." }
        require(product.costPriceMinor >= 0) { "Purchase cost cannot be negative." }
        require(product.alertMilli >= 0) { "Low-stock alert cannot be negative." }
        require(product.currencyCode in setOf("MMK", "CNY")) { "Unsupported shop currency." }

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


enum class NativeAuthMethod { GOOGLE, MERCHANT_CODE }
enum class NativeShopRole { PLATFORM_OWNER, OWNER, MANAGER, CASHIER, EMPLOYEE }

data class NativeAccessSnapshot(
    val uid: String,
    val email: String,
    val emailVerified: Boolean,
    val providerId: String,
    val shopId: String,
    val role: String,
    val membershipUid: String? = null,
    val membershipShopId: String? = null,
    val membershipRole: String? = null,
    val membershipStatus: String? = null,
    val licenseActive: Boolean = false,
    val merchantCodeAuthenticated: Boolean = false,
    val merchantStaff: Boolean = false,
    val merchantCode: String? = null,
    val merchantCodeHash: String? = null,
    val nowEpochMillis: Long = System.currentTimeMillis()
)

data class NativeShopSession(
    val uid: String,
    val shopId: String,
    val role: NativeShopRole,
    val authMethod: NativeAuthMethod,
    val licenseActive: Boolean,
    val resolvedAtEpochMillis: Long
)

/**
 * Client-side capability projection only. Firestore Rules and trusted callables
 * remain authoritative and must re-check every remote operation.
 */
object NativeShopAccessPolicy {
    const val PLATFORM_OWNER_EMAIL = "painglin102@gmail.com"

    fun resolve(snapshot: NativeAccessSnapshot): NativeShopSession? {
        val uid = snapshot.uid.trim()
        val email = snapshot.email.trim().lowercase()
        val shopId = snapshot.shopId.trim()
        if (uid.isEmpty() || shopId.isEmpty()) return null

        if (email == PLATFORM_OWNER_EMAIL) {
            if (!snapshot.emailVerified || snapshot.providerId != "google.com" || snapshot.merchantCodeAuthenticated) return null
            if (shopId != uid) return null
            return NativeShopSession(uid, uid, NativeShopRole.PLATFORM_OWNER, NativeAuthMethod.GOOGLE, true, snapshot.nowEpochMillis)
        }

        if (snapshot.merchantStaff && !snapshot.merchantCodeAuthenticated) return null

        if (snapshot.merchantCodeAuthenticated) {
            if (!snapshot.emailVerified || snapshot.providerId != "password" || !snapshot.merchantStaff ||
                !verifyMerchantCode(snapshot.merchantCode.orEmpty(), email, snapshot.merchantCodeHash.orEmpty()) ||
                snapshot.membershipUid != uid || snapshot.membershipShopId != shopId ||
                snapshot.membershipStatus != "active") return null
            val role = parseRole(snapshot.membershipRole ?: snapshot.role) ?: return null
            if (role !in setOf(NativeShopRole.MANAGER, NativeShopRole.CASHIER, NativeShopRole.EMPLOYEE)) return null
            if (!snapshot.licenseActive) return null
            return NativeShopSession(uid, shopId, role, NativeAuthMethod.MERCHANT_CODE, true, snapshot.nowEpochMillis)
        }

        if (!snapshot.emailVerified || snapshot.providerId != "google.com") return null
        if (!snapshot.licenseActive) return null

        val role = parseRole(snapshot.role) ?: return null
        if (role == NativeShopRole.PLATFORM_OWNER) return null
        if (role == NativeShopRole.OWNER && uid == shopId) {
            // Primary owner is the license UID; no duplicate shopMembers document is required.
            return NativeShopSession(uid, shopId, role, NativeAuthMethod.GOOGLE, true, snapshot.nowEpochMillis)
        }

        if (snapshot.membershipUid != uid ||
            snapshot.membershipShopId != shopId ||
            snapshot.membershipRole != role.name.lowercase() ||
            snapshot.membershipStatus != "active") return null

        return NativeShopSession(uid, shopId, role, NativeAuthMethod.GOOGLE, true, snapshot.nowEpochMillis)
    }

    fun merchantEmailForCode(code: String): String? {
        val normalized = code.trim().uppercase()
        if (!Regex("^[A-F0-9]{12}$").matches(normalized)) return null
        return "staff.${normalized.lowercase()}@akstaff.app"
    }

    fun merchantCodeHash(code: String): String? {
        val normalized = code.trim().uppercase()
        if (!Regex("^[A-F0-9]{12}$").matches(normalized)) return null
        val bytes = java.security.MessageDigest.getInstance("SHA-256")
            .digest(normalized.toByteArray(Charsets.UTF_8))
        return bytes.joinToString("") { "%02x".format(it) }
    }

    fun verifyMerchantCode(code: String, email: String, storedHash: String): Boolean {
        val expectedEmail = merchantEmailForCode(code) ?: return false
        val expectedHash = merchantCodeHash(code) ?: return false
        return email.trim().lowercase() == expectedEmail &&
            storedHash.trim().lowercase() == expectedHash
    }

    fun canRead(role: NativeShopRole, collection: String): Boolean = when (collection) {
        "products", "sales", "settings" -> role in setOf(
            NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER,
            NativeShopRole.CASHIER, NativeShopRole.EMPLOYEE
        )
        "purchases", "expenses", "adCampaigns", "productCosts", "saleCosts",
        "stocktakes", "stockMovements", "refunds", "cashClosings", "auditLogs", "supportReports" ->
            role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER)
        "people", "payments" -> role in setOf(
            NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER, NativeShopRole.CASHIER
        )
        else -> false
    }

    fun canCreate(role: NativeShopRole, collection: String): Boolean = when (collection) {
        "products", "purchases", "payments", "settings", "expenses", "adCampaigns",
        "productCosts", "saleCosts", "stocktakes", "stockMovements", "refunds", "cashClosings" ->
            role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER)
        "sales" -> role in setOf(
            NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER,
            NativeShopRole.CASHIER, NativeShopRole.EMPLOYEE
        )
        "people" -> role in setOf(
            NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER, NativeShopRole.CASHIER
        )
        "auditLogs", "supportReports" -> role in setOf(
            NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER,
            NativeShopRole.CASHIER, NativeShopRole.EMPLOYEE
        )
        else -> false
    }

    fun canUpdate(role: NativeShopRole, collection: String, changedFields: Set<String>): Boolean = when (collection) {
        "products" -> when (role) {
            NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER -> true
            NativeShopRole.CASHIER, NativeShopRole.EMPLOYEE -> changedFields.isNotEmpty() && changedFields.all { it == "stock" }
            else -> false
        }
        "sales", "purchases", "payments", "settings", "expenses", "adCampaigns", "productCosts", "saleCosts" ->
            role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER) &&
                (collection != "sales" || role != NativeShopRole.CASHIER)
        "people" -> role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER, NativeShopRole.CASHIER)
        else -> role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER)
    }

    fun canDelete(role: NativeShopRole, collection: String): Boolean =
        role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER) ||
            (role == NativeShopRole.MANAGER && collection in setOf(
                "products", "purchases", "people", "payments", "expenses", "productCosts", "saleCosts", "adCampaigns"
            ))

    fun canCreateStockMovement(role: NativeShopRole, type: String, quantity: Double): Boolean =
        role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER) ||
            (role in setOf(NativeShopRole.CASHIER, NativeShopRole.EMPLOYEE) &&
                type == "SALE_OUT" && quantity < 0)

    fun canApplySaleDiscount(role: NativeShopRole, discount: Double): Boolean =
        role !in setOf(NativeShopRole.CASHIER, NativeShopRole.EMPLOYEE) || discount == 0.0

    fun canWriteWorkspaceMeta(role: NativeShopRole): Boolean =
        role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER, NativeShopRole.CASHIER)

    /** Callable versioned workspace is intentionally distinct from direct POS collection Rules. */
    fun canWriteVersionedWorkspace(role: NativeShopRole, collection: String): Boolean = when (role) {
        NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER ->
            collection in setOf("products", "sales", "purchases", "people", "payments", "expenses")
        NativeShopRole.CASHIER -> collection in setOf("products", "sales", "people", "payments")
        NativeShopRole.EMPLOYEE -> collection in setOf("products", "sales", "payments")
        NativeShopRole.MANAGER -> false
    }

    private fun parseRole(value: String): NativeShopRole? = when (value.trim().lowercase()) {
        "owner" -> NativeShopRole.OWNER
        "manager" -> NativeShopRole.MANAGER
        "cashier" -> NativeShopRole.CASHIER
        "employee" -> NativeShopRole.EMPLOYEE
        else -> null
    }
}
