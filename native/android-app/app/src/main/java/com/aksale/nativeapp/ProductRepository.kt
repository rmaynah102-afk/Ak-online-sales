package com.aksale.nativeapp

import androidx.room.withTransaction
import android.app.Activity
import android.content.Context
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.Source
import com.google.firebase.firestore.SetOptions
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.flow.Flow
import kotlin.math.roundToLong

class ProductRepository(private val database: AkSaleDatabase) {
    private val products = database.products()
    private val outbox = database.syncOutbox()

    fun observePendingCount(shopId: String): Flow<Int> =
        outbox.observePendingCount(shopId)

    suspend fun saveProduct(
        product: ProductEntity,
        isNew: Boolean,
        syncCost: Boolean = false
    ) {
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
            val previous = if (isNew) null else products.findById(product.id, product.shopId)
            if (isNew) {
                products.insert(product)
            } else {
                check(previous != null) { "Product was not found in this shop." }
                val changed = products.update(product)
                check(changed == 1) { "Product was not found in this shop." }
            }

            val productPayload = JSONObject(product.toSyncPayload())
            if (!isNew) productPayload.remove("stock")
            outbox.enqueue(
                SyncOutboxEntity(
                    shopId = product.shopId,
                    entityType = "product",
                    entityId = product.id,
                    operationType = "UPSERT",
                    payloadJson = productPayload.toString(),
                    createdAtMillis = System.currentTimeMillis()
                )
            )

            if (!isNew && previous != null && previous.stockMilli != product.stockMilli) {
                require(product.stockMilli >= 0L) { "Stock cannot be negative." }
                val adjustmentId = UUID.randomUUID().toString()
                outbox.enqueue(
                    SyncOutboxEntity(
                        shopId = product.shopId,
                        entityType = "stockAdjustment",
                        entityId = adjustmentId,
                        operationType = "ADJUST",
                        payloadJson = JSONObject()
                            .put("id", adjustmentId)
                            .put("shopId", product.shopId)
                            .put("productId", product.id)
                            .put("expectedStockMilli", previous.stockMilli)
                            .put("newStockMilli", product.stockMilli)
                            .put("createdAtMillis", System.currentTimeMillis())
                            .toString()
                    )
                )
            }

            if (syncCost && (isNew || previous?.costPriceMinor != product.costPriceMinor)) {
                outbox.enqueue(
                    SyncOutboxEntity(
                        shopId = product.shopId,
                        entityType = "productCost",
                        entityId = product.id,
                        operationType = "UPSERT",
                        payloadJson = product.toProductCostSyncPayload(),
                        createdAtMillis = System.currentTimeMillis()
                    )
                )
            }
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

            val updatedProduct = products.findById(productId, shopId)
                ?: throw IllegalStateException("Updated product could not be loaded.")
            outbox.enqueue(
                SyncOutboxEntity(
                    shopId = shopId,
                    entityType = "product",
                    entityId = productId,
                    operationType = if (archived) "ARCHIVE" else "RESTORE",
                    payloadJson = updatedProduct.toSyncPayload(),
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
    val resolvedAtEpochMillis: Long,
    val merchantCode: String? = null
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
            return NativeShopSession(uid, shopId, role, NativeAuthMethod.MERCHANT_CODE, true, snapshot.nowEpochMillis, snapshot.merchantCode)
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


data class NativeFirebaseSetupState(
    val configured: Boolean,
    val message: String
)

class NativeAuthRepository(context: Context) {
    private val appContext = context.applicationContext
    private val credentialManager = CredentialManager.create(appContext)
    private var firebaseApp: FirebaseApp? = null
    private var initializationError: String? = null
    private var auth: FirebaseAuth? = null
    private var firestore: FirebaseFirestore? = null

    lateinit var setupState: NativeFirebaseSetupState
        private set

    val googleSignInConfigured: Boolean
        get() = setupState.configured && BuildConfig.AK_GOOGLE_WEB_CLIENT_ID.isNotBlank()

    init {
        val apiKey = BuildConfig.AK_FIREBASE_API_KEY.trim()
        val appId = BuildConfig.AK_FIREBASE_APP_ID.trim()
        val projectId = BuildConfig.AK_FIREBASE_PROJECT_ID.trim()
        val senderId = BuildConfig.AK_FIREBASE_SENDER_ID.trim()
        val missing = buildList {
            if (apiKey.isBlank()) add("Firebase API Key")
            if (appId.isBlank()) add("Native Firebase App ID")
            if (projectId.isBlank()) add("Firebase Project ID")
            if (senderId.isBlank()) add("Firebase Sender ID")
        }

        if (missing.isNotEmpty()) {
            initializationError = "Firebase app registration is not configured: " + missing.joinToString(", ")
            setupState = NativeFirebaseSetupState(false, initializationError!!)
        } else {
            try {
                val options = FirebaseOptions.Builder()
                    .setApiKey(apiKey)
                    .setApplicationId(appId)
                    .setProjectId(projectId)
                    .setGcmSenderId(senderId)
                    .build()
                firebaseApp = FirebaseApp.getApps(appContext).firstOrNull { it.name == NATIVE_FIREBASE_APP_NAME }
                    ?: FirebaseApp.initializeApp(appContext, options, NATIVE_FIREBASE_APP_NAME)
                auth = FirebaseAuth.getInstance(firebaseApp!!)
                firestore = FirebaseFirestore.getInstance(firebaseApp!!)
                initializationError = null
                setupState = NativeFirebaseSetupState(true, "Firebase configuration loaded.")
            } catch (error: Exception) {
                initializationError = "Firebase initialization failed: " + (error.message ?: error.javaClass.simpleName)
                setupState = NativeFirebaseSetupState(false, initializationError!!)
            }
        }
    }

    fun currentUserExists(): Boolean = auth?.currentUser != null

    suspend fun restoreSession(): NativeShopSession? {
        val current = auth?.currentUser ?: return null
        return try {
            resolveSignedInUser(
                current,
                merchantCode = null,
                // Always re-check membership and license against the server on
                // app resume. Cached licenses can be expired or revoked.
                source = Source.SERVER,
                allowOwnerProvisioning = false
            )
        } catch (error: Exception) {
            // Keep Firebase's persisted account on transient network errors so the
            // next retry can restore the cached session instead of forcing login.
            if (error !is FirebaseFirestoreException ||
                error.code !in setOf(
                    FirebaseFirestoreException.Code.UNAVAILABLE,
                    FirebaseFirestoreException.Code.DEADLINE_EXCEEDED,
                    FirebaseFirestoreException.Code.ABORTED
                )) {
                try { auth?.signOut() } catch (_: Exception) {}
            }
            throw error
        }
    }

    suspend fun signInWithGoogle(activity: Activity): NativeShopSession {
        val firebaseAuth = requireAuth()
        val webClientId = BuildConfig.AK_GOOGLE_WEB_CLIENT_ID.trim()
        require(webClientId.isNotBlank()) {
            "Google Web OAuth Client ID is missing. Register the Native Android package in Firebase and configure its OAuth client."
        }

        // Returning users are offered their previously authorized Google account
        // first. Only first-time users fall back to the full account picker.
        val authorizedOption = GetGoogleIdOption.Builder()
            .setFilterByAuthorizedAccounts(true)
            .setServerClientId(webClientId)
            .setAutoSelectEnabled(true)
            .build()
        val authorizedRequest = GetCredentialRequest.Builder()
            .addCredentialOption(authorizedOption)
            .build()
        val result = try {
            credentialManager.getCredential(activity, authorizedRequest)
        } catch (_: NoCredentialException) {
            val allAccountsOption = GetGoogleIdOption.Builder()
                .setFilterByAuthorizedAccounts(false)
                .setServerClientId(webClientId)
                .setAutoSelectEnabled(false)
                .build()
            val allAccountsRequest = GetCredentialRequest.Builder()
                .addCredentialOption(allAccountsOption)
                .build()
            credentialManager.getCredential(activity, allAccountsRequest)
        }

        val custom = result.credential as? CustomCredential
            ?: throw IllegalStateException("Google Credential Manager returned an unsupported credential.")
        require(custom.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
            "Google ID Token credential was not returned."
        }
        val googleToken = GoogleIdTokenCredential.createFrom(custom.data).idToken
        require(googleToken.isNotBlank()) { "Google ID Token is empty." }

        return try {
            val firebaseCredential = GoogleAuthProvider.getCredential(googleToken, null)
            val user = firebaseAuth.signInWithCredential(firebaseCredential).await().user
                ?: throw IllegalStateException("Firebase did not return a signed-in Google user.")
            resolveSignedInUser(user, merchantCode = null)
        } catch (error: Exception) {
            try { firebaseAuth.signOut() } catch (_: Exception) {}
            throw error
        }
    }

    suspend fun signInWithMerchantCode(code: String, password: String): NativeShopSession {
        val firebaseAuth = requireAuth()
        val normalizedCode = code.trim().uppercase()
        val email = NativeShopAccessPolicy.merchantEmailForCode(normalizedCode)
            ?: throw IllegalArgumentException("Merchant Code must contain exactly 12 hexadecimal characters.")
        require(password.length in 8..128) { "Staff password length is invalid." }

        return try {
            val user = firebaseAuth.signInWithEmailAndPassword(email, password).await().user
                ?: throw IllegalStateException("Firebase did not return a Merchant Code user.")
            verifyMerchantStaffSession(user, normalizedCode)
        } catch (error: Exception) {
            try { firebaseAuth.signOut() } catch (_: Exception) {}
            throw error
        }
    }

    suspend fun signOut() {
        auth?.signOut()
        try {
            credentialManager.clearCredentialState(ClearCredentialStateRequest())
        } catch (_: Exception) {
            // Firebase sign-out has already completed; credential clearing is best-effort.
        }
    }

    suspend fun syncProductCatalog(
        database: AkSaleDatabase,
        session: NativeShopSession
    ): NativeCatalogSyncResult {
        val currentUser = requireAuth().currentUser
            ?: throw IllegalStateException("Sign in before syncing this shop.")
        require(currentUser.uid == session.uid) { "The signed-in account changed. Sign in again." }
        val verifiedSession = resolveSignedInUser(currentUser, null, allowOwnerProvisioning = false)
        require(verifiedSession.shopId == session.shopId && verifiedSession.role == session.role) {
            "Shop access changed. Sign in again before syncing."
        }
        val cloud = firestore ?: throw IllegalStateException("Firebase Cloud Firestore is not configured.")
        val shopRecords = cloud.collection("shops")
            .document(session.shopId)
            .collection("pos")
        val productRecords = shopRecords.document("products").collection("records")
        val productCostRecords = shopRecords.document("productCosts").collection("records")
        val canSyncCost = session.role in setOf(
            NativeShopRole.PLATFORM_OWNER,
            NativeShopRole.OWNER,
            NativeShopRole.MANAGER
        )

        var uploaded = 0
        while (true) {
            val pending = database.syncOutbox().pendingBatchForTypes(session.shopId, listOf("product", "productCost"), 100)
            if (pending.isEmpty()) break
            for (operation in pending) {
                require(operation.shopId == session.shopId &&
                    operation.entityType in setOf("product", "productCost")) {
                    "This sync queue contains an unsupported or cross-shop operation."
                }
                try {
                    val payload = JSONObject(operation.payloadJson)
                    require(payload.optString("id") == operation.entityId &&
                        payload.optString("shopId") == session.shopId) {
                        "A queued record does not match the active shop."
                    }
                    when (operation.entityType) {
                        "product" -> {
                            val productRef = productRecords.document(operation.entityId)
                            val remoteBeforeWrite = productRef.get(Source.SERVER).await()
                            val upload = payload.toFirestoreMap().toMutableMap()
                            // Cloud stock is authoritative once a product exists. A stale
                            // offline catalog edit must never restore stock already sold by
                            // another device. New products still upload their opening stock.
                            if (remoteBeforeWrite.exists) upload.remove("stock")
                            productRef.set(upload, SetOptions.merge()).await()
                        }
                        "productCost" -> {
                            require(canSyncCost) {
                                "Only the shop owner or manager can sync purchase cost data."
                            }
                            require(payload.optString("currencyCode") in setOf("MMK", "CNY")) {
                                "A queued product cost has an invalid currency."
                            }
                            require(payload.has("cost") && payload.optDouble("cost", -1.0) >= 0.0) {
                                "A queued product cost is invalid."
                            }
                            productCostRecords.document(operation.entityId)
                                .set(payload.toFirestoreMap(), SetOptions.merge())
                                .await()
                        }
                    }
                    database.syncOutbox().markSynced(operation.operationId)
                    uploaded++
                } catch (error: Exception) {
                    database.syncOutbox().markRetry(
                        operation.operationId,
                        error.message ?: error.javaClass.simpleName
                    )
                    throw error
                }
            }
        }

        val remoteSnapshot = productRecords.get(Source.SERVER).await()
        val remoteCostSnapshot = if (canSyncCost) {
            productCostRecords.get(Source.SERVER).await()
        } else null
        var downloaded = 0
        var conflicts = 0
        var skippedForNewLocalChanges = false
        database.withTransaction {
            if (database.syncOutbox().pendingCount(session.shopId) > 0) {
                skippedForNewLocalChanges = true
                return@withTransaction
            }
            for (document in remoteSnapshot.documents) {
                val sku = document.getString("sku")?.trim().orEmpty()
                val name = document.getString("name")?.trim().orEmpty()
                if (sku.isBlank() || name.isBlank()) continue
                val existingById = database.products().findById(document.id, session.shopId)
                val existingBySku = database.products().findBySku(session.shopId, sku)
                if (existingBySku != null && existingBySku.id != document.id) {
                    conflicts++
                    continue
                }
                val remoteUpdatedAt = document.getLong("updatedAtMillis")
                    ?: document.getTimestamp("updatedAt")?.toDate()?.time
                    ?: 0L
                if (existingById != null && existingById.updatedAtMillis > remoteUpdatedAt) continue

                val currency = document.getString("currencyCode")?.uppercase() ?: "MMK"
                if (currency !in setOf("MMK", "CNY")) {
                    conflicts++
                    continue
                }
                val remoteProduct = ProductEntity(
                    id = document.id,
                    shopId = session.shopId,
                    name = name,
                    sku = sku,
                    barcode = document.getString("barcode") ?: "",
                    category = document.getString("category") ?: "",
                    unit = document.getString("unit") ?: "ခု",
                    stockMilli = remoteNumberToMilli(document.get("stock")),
                    alertMilli = remoteNumberToMilli(document.get("alert")),
                    currencyCode = currency,
                    retailPriceMinor = remoteMoneyToMinor(document.get("retail"), currency),
                    wholesalePriceMinor = remoteMoneyToMinor(document.get("wholesale"), currency),
                    costPriceMinor = existingById?.costPriceMinor ?: 0L,
                    imageUrl = document.getString("imageUrl") ?: "",
                    imagePath = existingById?.imagePath ?: "",
                    archived = document.getBoolean("archived") ?: false,
                    updatedAtMillis = remoteUpdatedAt
                )
                database.products().upsertFromCloud(remoteProduct)
                downloaded++
            }

            if (remoteCostSnapshot != null) {
                for (costDocument in remoteCostSnapshot.documents) {
                    val costValue = costDocument.get("cost") as? Number ?: continue
                    val existing = database.products().findById(costDocument.id, session.shopId) ?: continue
                    val currency = costDocument.getString("currencyCode")?.uppercase()
                        ?: existing.currencyCode
                    if (currency !in setOf("MMK", "CNY")) {
                        conflicts++
                        continue
                    }
                    val costMinor = remoteMoneyToMinor(costValue, currency)
                    database.products().updateCostFromCloud(
                        id = costDocument.id,
                        shopId = session.shopId,
                        costPriceMinor = costMinor
                    )
                }
            }
        }
        val pendingCount = database.syncOutbox().pendingCount(session.shopId)
        return NativeCatalogSyncResult(
            uploaded = uploaded,
            downloaded = downloaded,
            conflicts = conflicts,
            pending = pendingCount,
            pullSkippedForNewLocalChanges = skippedForNewLocalChanges
        )
    }



    suspend fun syncPendingStockAdjustments(
        database: AkSaleDatabase,
        session: NativeShopSession
    ): Int {
        require(session.role in setOf(NativeShopRole.PLATFORM_OWNER, NativeShopRole.OWNER, NativeShopRole.MANAGER)) {
            "Only the shop owner or manager can sync stock adjustments."
        }
        val currentUser = requireAuth().currentUser
            ?: throw IllegalStateException("Sign in before syncing stock adjustments.")
        require(currentUser.uid == session.uid) { "The signed-in account changed. Sign in again." }
        val verified = resolveSignedInUser(currentUser, null, allowOwnerProvisioning = false)
        require(verified.shopId == session.shopId && verified.role == session.role) {
            "Shop access changed. Sign in again before syncing stock adjustments."
        }
        val firebase = firebaseApp ?: throw IllegalStateException("Firebase is not initialized.")
        val callable = FirebaseFunctions.getInstance(firebase, "us-central1")
            .getHttpsCallable("syncNativeStockAdjustment")
        val queue = database.syncOutbox().pendingBatchForTypes(
            session.shopId, listOf("stockAdjustment"), 500
        )
        var uploaded = 0
        for (operation in queue) {
            require(operation.shopId == session.shopId && operation.entityId.isNotBlank()) {
                "A stock adjustment belongs to another shop or has no ID."
            }
            try {
                val payload = JSONObject(operation.payloadJson)
                require(payload.optString("id") == operation.entityId &&
                    payload.optString("shopId") == session.shopId) {
                    "A queued stock adjustment does not match the active shop."
                }
                val response = callable.call(
                    mapOf("adjustment" to payload.toFirestoreMap())
                ).await()
                val data = response.data as? Map<*, *>
                    ?: throw IllegalStateException("Stock adjustment returned an invalid server response.")
                check(data["ok"] == true) { "Stock adjustment was not accepted by the server." }
                database.syncOutbox().markSynced(operation.operationId)
                uploaded++
            } catch (error: Exception) {
                database.syncOutbox().markRetry(
                    operation.operationId,
                    error.message ?: error.javaClass.simpleName
                )
                throw error
            }
        }
        return uploaded
    }

    /**
     * Sends each offline sale through a trusted callable. The server validates
     * shop membership and atomically checks/decrements cloud stock before
     * accepting the sale. Repeated requests are safe via sale ID + fingerprint.
     */
    suspend fun syncPendingSales(
        database: AkSaleDatabase,
        session: NativeShopSession
    ): Int {
        val currentUser = requireAuth().currentUser
            ?: throw IllegalStateException("Sign in before syncing sales.")
        require(currentUser.uid == session.uid) { "The signed-in account changed. Sign in again." }
        val verified = resolveSignedInUser(currentUser, null, allowOwnerProvisioning = false)
        require(verified.shopId == session.shopId && verified.role == session.role) {
            "Shop access changed. Sign in again before syncing sales."
        }
        val firebase = firebaseApp ?: throw IllegalStateException("Firebase is not initialized.")
        val callable = FirebaseFunctions.getInstance(firebase, "us-central1")
            .getHttpsCallable("syncNativeSale")
        val queue = database.syncOutbox().pendingBatchForTypes(
            session.shopId,
            listOf("sale", "saleLine", "payment", "stockMovement", "customerLedger"),
            1000
        )
        val saleOperations = queue.filter { it.entityType == "sale" }
        var uploaded = 0
        for (operation in saleOperations) {
            require(operation.shopId == session.shopId && operation.entityId.isNotBlank()) {
                "A queued sale belongs to another shop or has no ID."
            }
            val sale = database.sales().findSale(operation.entityId, session.shopId)
                ?: throw IllegalStateException("A queued sale is missing from the local database.")
            val lines = database.sales().linesForSale(sale.id, session.shopId)
            val payments = database.sales().paymentsForSale(sale.id, session.shopId)
            val movements = database.sales().movementsForSale(sale.id, session.shopId)
            val ledger = database.sales().ledgerForSale(sale.id, session.shopId)
            require(lines.isNotEmpty() && lines.size <= 300 && payments.size <= 30 &&
                movements.size == lines.size) {
                "Sale ${sale.receiptNumber} has incomplete or oversized local records."
            }
            val saleMap = mapOf(
                "id" to sale.id,
                "shopId" to sale.shopId,
                "receiptNumber" to sale.receiptNumber,
                "currencyCode" to sale.currencyCode,
                "subtotalMinor" to sale.subtotalMinor,
                "discountMinor" to sale.discountMinor,
                "totalMinor" to sale.totalMinor,
                "tenderedMinor" to sale.tenderedMinor,
                "changeMinor" to sale.changeMinor,
                "balanceDueMinor" to sale.balanceDueMinor,
                "status" to sale.status,
                "customerId" to sale.customerId,
                "createdAtMillis" to sale.createdAtMillis,
                "createdByUid" to sale.createdByUid,
                "requestFingerprint" to sale.requestFingerprint
            )
            val lineMaps = lines.map { line ->
                mapOf(
                    "id" to line.id, "saleId" to line.saleId, "shopId" to line.shopId,
                    "productId" to line.productId, "skuSnapshot" to line.skuSnapshot,
                    "nameSnapshot" to line.nameSnapshot, "unit" to line.unit,
                    "currencyCode" to line.currencyCode, "quantityMilli" to line.quantityMilli,
                    "unitPriceMinor" to line.unitPriceMinor, "lineTotalMinor" to line.lineTotalMinor,
                    "priceType" to line.priceType, "createdAtMillis" to line.createdAtMillis
                )
            }
            val paymentMaps = payments.map { payment ->
                mapOf(
                    "id" to payment.id, "saleId" to payment.saleId, "shopId" to payment.shopId,
                    "tenderType" to payment.tenderType, "amountMinor" to payment.amountMinor,
                    "reference" to payment.reference, "createdAtMillis" to payment.createdAtMillis,
                    "createdByUid" to payment.createdByUid
                )
            }
            val movementMaps = movements.map { movement ->
                mapOf(
                    "id" to movement.id, "productId" to movement.productId,
                    "quantityDeltaMilli" to movement.quantityDeltaMilli,
                    "balanceAfterMilli" to movement.balanceAfterMilli,
                    "reason" to movement.reason, "createdAtMillis" to movement.createdAtMillis
                )
            }
            val ledgerMap = ledger?.let {
                mapOf(
                    "id" to it.id, "customerId" to it.customerId, "entryType" to it.entryType,
                    "currencyCode" to it.currencyCode, "debitMinor" to it.debitMinor,
                    "creditMinor" to it.creditMinor
                )
            }
            try {
                val response = callable.call(
                    mapOf(
                        "sale" to saleMap,
                        "lines" to lineMaps,
                        "payments" to paymentMaps,
                        "stockMovements" to movementMaps,
                        "customerLedgerEntry" to ledgerMap
                    )
                ).await()
                val data = response.data as? Map<*, *>
                    ?: throw IllegalStateException("Sale Sync returned an invalid server response.")
                check(data["ok"] == true) { "Sale Sync was not accepted by the server." }
                database.withTransaction {
                    val outbox = database.syncOutbox()
                    outbox.markEntitySynced(session.shopId, "sale", sale.id)
                    lines.forEach { outbox.markEntitySynced(session.shopId, "saleLine", it.id) }
                    payments.forEach { outbox.markEntitySynced(session.shopId, "payment", it.id) }
                    movements.forEach { outbox.markEntitySynced(session.shopId, "stockMovement", it.id) }
                    ledger?.let { outbox.markEntitySynced(session.shopId, "customerLedger", it.id) }
                }
                uploaded++
            } catch (error: Exception) {
                database.syncOutbox().markRetry(
                    operation.operationId,
                    error.message ?: error.javaClass.simpleName
                )
                throw error
            }
        }
        return uploaded
    }

    private fun remoteNumberToMilli(value: Any?): Long {
        val number = (value as? Number)?.toDouble() ?: 0.0
        require(number.isFinite() && number >= 0.0) { "Cloud product contains an invalid quantity." }
        return (number * 1000.0).roundToLong()
    }

    private fun remoteMoneyToMinor(value: Any?, currencyCode: String): Long {
        val number = (value as? Number)?.toDouble() ?: 0.0
        require(number.isFinite() && number >= 0.0) { "Cloud product contains an invalid price." }
        val factor = if (currencyCode == "CNY") 100.0 else 1.0
        return (number * factor).roundToLong()
    }

    private fun JSONObject.toFirestoreMap(): Map<String, Any?> =
        keys().asSequence().associateWith { key -> get(key) }

    suspend fun provisionMerchantStaff(
        name: String,
        role: String,
        password: String
    ): ProvisionedMerchantStaff {
        require(role in setOf("manager", "cashier", "employee")) { "Select a supported staff role." }
        require(name.trim().length in 2..80) { "Staff name must contain 2 to 80 characters." }
        require(password.length in 8..128) { "Staff password must contain 8 to 128 characters." }
        val response = workerPost("/staff/provision", JSONObject()
            .put("name", name.trim())
            .put("role", role)
            .put("password", password))
        return ProvisionedMerchantStaff(
            uid = response.getString("uid"),
            code = response.getString("code"),
            name = response.optString("name", name.trim()),
            role = response.optString("role", role),
            slot = response.optInt("slot", 0)
        )
    }

    suspend fun listMerchantStaff(): List<MerchantStaffMember> {
        val response = workerPost("/staff/list", JSONObject())
        val members = response.optJSONArray("members") ?: JSONArray()
        return (0 until members.length()).mapNotNull { index ->
            val member = members.optJSONObject(index) ?: return@mapNotNull null
            MerchantStaffMember(
                uid = member.optString("uid"),
                name = member.optString("name"),
                role = member.optString("role"),
                status = member.optString("status")
            ).takeIf { it.uid.isNotBlank() }
        }
    }

    suspend fun revokeMerchantStaff(memberUid: String) {
        require(memberUid.matches(Regex("^[A-Za-z0-9_-]{10,128}$"))) { "Staff account ID is invalid." }
        workerPost("/staff/revoke", JSONObject().put("memberUid", memberUid))
    }

    private suspend fun workerPost(path: String, body: JSONObject): JSONObject {
        val currentUser = requireAuth().currentUser
            ?: throw IllegalStateException("A verified shop-owner session is required.")
        val apiKey = BuildConfig.AK_FIREBASE_API_KEY.trim()
        require(apiKey.isNotBlank()) { "Firebase API Key is not configured." }
        val idToken = currentUser.getIdToken(false).await().token
            ?: throw IllegalStateException("Firebase did not provide an ID token.")

        return withContext(Dispatchers.IO) {
            val connection = (URL(WORKER_BASE_URL + path).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 15000
                readTimeout = 20000
                doOutput = true
                setRequestProperty("Authorization", "Bearer " + idToken)
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Accept", "application/json")
            }
            try {
                val requestBody = JSONObject(body.toString()).put("apiKey", apiKey).toString()
                connection.outputStream.use { it.write(requestBody.toByteArray(Charsets.UTF_8)) }
                val status = connection.responseCode
                val responseText = (if (status in 200..299) connection.inputStream else connection.errorStream)
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                val response = try { JSONObject(responseText) } catch (_: Exception) {
                    JSONObject().put("error", "Worker returned an invalid response ($status).")
                }
                if (status !in 200..299 || response.optBoolean("ok") != true) {
                    throw IllegalStateException(response.optString("error").ifBlank { "Worker request failed ($status)." })
                }
                response
            } finally {
                connection.disconnect()
            }
        }
    }

    private suspend fun claimGoogleOwnerInvitation(user: FirebaseUser): String {
        val email = user.email?.trim()?.lowercase().orEmpty()
        require(user.isEmailVerified && email.isNotBlank() &&
            email != NativeShopAccessPolicy.PLATFORM_OWNER_EMAIL) {
            "Only a verified Google shop-owner account can claim this invitation."
        }
        val token = user.getIdToken(false).await()
        val provider = (token.claims["firebase"] as? Map<*, *>)?.get("sign_in_provider") as? String
        require(provider == "google.com") { "Shop-owner verification requires Google sign-in." }

        val cloud = firestore ?: throw IllegalStateException("Firebase Cloud Firestore is not configured.")
        val inviteRef = cloud.collection("pendingOwnerInvites").document(email)

        return cloud.runTransaction { transaction ->
            val inviteSnapshot = transaction.get(inviteRef)
            require(inviteSnapshot.exists()) { "No Platform Owner invitation exists for this Google Gmail." }
            val invite = inviteSnapshot.data.orEmpty()
            require((invite["email"] as? String)?.equals(email, ignoreCase = true) == true) {
                "The invitation email does not match the verified Google account."
            }
            val expiresAt = inviteSnapshot.getTimestamp("expiresAt")
            require(expiresAt != null && expiresAt.toDate().after(java.util.Date())) {
                "The shop invitation has expired. Contact the Platform Owner."
            }

            val status = invite["status"] as? String
            val isSecondary = invite["secondaryOwner"] == true || status == "pending-secondary"
            if (isSecondary) {
                require(status == "pending-secondary" &&
                    invite["platformOwnerApproved"] == true &&
                    invite["createdByPlatformOwner"] == NativeShopAccessPolicy.PLATFORM_OWNER_EMAIL) {
                    "The secondary Google account has not been approved by the Platform Owner."
                }
                val shopId = (invite["shopId"] as? String).orEmpty().trim()
                require(shopId.isNotBlank() && shopId != user.uid) {
                    "The secondary owner invitation has an invalid shop ID."
                }
                val licenseRef = cloud.collection("licenses").document(shopId)
                val memberRef = cloud.collection("shopMembers").document(user.uid)
                val ownLicenseRef = cloud.collection("licenses").document(user.uid)
                val licenseSnapshot = transaction.get(licenseRef)
                val memberSnapshot = transaction.get(memberRef)
                val ownLicenseSnapshot = transaction.get(ownLicenseRef)
                val licenseExpiry = licenseSnapshot.getTimestamp("expiresAt")
                require(licenseSnapshot.exists() &&
                    licenseSnapshot.getString("status") == "active" &&
                    licenseExpiry != null &&
                    licenseExpiry.toDate().after(java.util.Date())) {
                    "The primary shop license is inactive or expired."
                }
                if (memberSnapshot.exists()) {
                    val member = memberSnapshot.data.orEmpty()
                    require(member["shopId"] == shopId && member["role"] == "owner" &&
                        member["status"] == "active" && member["email"] == email) {
                        "This Google account is already linked to another shop or role."
                    }
                } else {
                    if (ownLicenseSnapshot.exists()) {
                        val ownLicense = ownLicenseSnapshot.data.orEmpty()
                        require(ownLicense["status"] == "pending_payment" &&
                            ownLicense["plan"] == "awaiting-owner-approval") {
                            "This Gmail already owns a separate shop license. Ask the Platform Owner to resolve the duplicate first."
                        }
                    }
                    transaction.set(memberRef, mapOf(
                        "shopId" to shopId,
                        "role" to "owner",
                        "status" to "active",
                        "email" to email,
                        "displayName" to (user.displayName ?: ""),
                        "createdBy" to shopId,
                        "createdAt" to com.google.firebase.firestore.FieldValue.serverTimestamp(),
                        "merchantStaff" to false,
                        "secondaryOwner" to true
                    ))
                    transaction.update(inviteRef, mapOf(
                        "status" to "claimed-secondary",
                        "claimedUid" to user.uid,
                        "claimedAt" to com.google.firebase.firestore.FieldValue.serverTimestamp()
                    ))
                    if (ownLicenseSnapshot.exists()) {
                        // Remove only the stale, inactive placeholder license. The
                        // Firestore Rule ties this delete to the same approved owner
                        // invitation and active secondary-owner membership transaction.
                        transaction.delete(ownLicenseRef)
                    }
                }
                return@runTransaction shopId
            }

            require(status == "pending" || status == "claimed") {
                "The Platform Owner invitation is closed or has already been used by another account."
            }
            val licenseRef = cloud.collection("licenses").document(user.uid)
            val capacityRef = cloud.collection("platformMeta").document("shopCapacity")
            val licenseSnapshot = transaction.get(licenseRef)
            val license = licenseSnapshot.data.orEmpty()
            val capacitySnapshot = transaction.get(capacityRef)

            if (status == "claimed" && invite["claimedUid"] == user.uid) {
                val activeExpiry = licenseSnapshot.getTimestamp("expiresAt")
                require(licenseSnapshot.exists() &&
                    license["email"] == email &&
                    license["status"] == "active" &&
                    activeExpiry != null &&
                    activeExpiry.toDate().after(java.util.Date())) {
                    "This claimed shop account has been suspended or expired."
                }
                return@runTransaction user.uid
            }

            require(status == "pending") {
                "This invitation is already claimed by another Google account."
            }
            require(inviteSnapshot.getString("email")?.equals(email, ignoreCase = true) == true) {
                "The invitation does not match this Google account."
            }
            if (licenseSnapshot.exists()) {
                require((license["email"] as? String)?.equals(email, ignoreCase = true) == true) {
                    "This Firebase account is already associated with a different shop Gmail."
                }
                require(license["status"] == "pending_payment" &&
                    license["plan"] == "awaiting-owner-approval") {
                    "This Gmail already has a shop license. Ask the Platform Owner to review it."
                }
            }
            require(capacitySnapshot.exists()) {
                "Shop capacity has not been initialized by the Platform Owner."
            }
            val activeCount = capacitySnapshot.getLong("activeShopCount") ?: -1L
            require(activeCount in 0L..49L) {
                "The 50-shop active capacity is full or its counter needs owner review."
            }
            val shopName = (invite["shopName"] as? String).orEmpty().trim()
            val industryType = (invite["industryType"] as? String).orEmpty().trim()
            require(shopName.length in 2..100 && industryType.isNotBlank()) {
                "The shop invitation is missing a valid shop name or industry."
            }
            transaction.set(licenseRef, mapOf(
                "uid" to user.uid,
                "email" to email,
                "secondEmail" to (invite["secondEmail"] as? String).orEmpty(),
                "shopName" to shopName,
                "industryType" to industryType,
                "status" to "active",
                "plan" to "owner-managed",
                "expiresAt" to expiresAt,
                "provisionedBy" to (invite["invitedBy"] as? String).orEmpty(),
                "provisionedAt" to com.google.firebase.firestore.FieldValue.serverTimestamp(),
                "updatedAt" to com.google.firebase.firestore.FieldValue.serverTimestamp()
            ), SetOptions.merge())
            transaction.update(inviteRef, mapOf(
                "status" to "claimed",
                "claimedUid" to user.uid,
                "claimedAt" to com.google.firebase.firestore.FieldValue.serverTimestamp()
            ))
            transaction.update(capacityRef, mapOf(
                "activeShopCount" to activeCount + 1L,
                "lastIssuedUid" to user.uid,
                "updatedAt" to com.google.firebase.firestore.FieldValue.serverTimestamp()
            ))
            user.uid
        }.await()
    }

    private suspend fun workerCall(functionName: String, data: JSONObject = JSONObject()): JSONObject {
        require(functionName.matches(Regex("^[A-Za-z0-9_]{1,80}$"))) {
            "Firebase callable name is invalid."
        }
        val currentUser = requireAuth().currentUser
            ?: throw IllegalStateException("A verified Google account is required.")
        val idToken = currentUser.getIdToken(false).await().token
            ?: throw IllegalStateException("Firebase did not provide an ID token.")

        return withContext(Dispatchers.IO) {
            val connection = (URL("$WORKER_BASE_URL/call/$functionName").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 12000
                readTimeout = 18000
                doOutput = true
                setRequestProperty("Authorization", "Bearer " + idToken)
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Accept", "application/json")
            }
            try {
                val requestBody = JSONObject().put("data", data).toString()
                connection.outputStream.use { it.write(requestBody.toByteArray(Charsets.UTF_8)) }
                val status = connection.responseCode
                val responseText = (if (status in 200..299) connection.inputStream else connection.errorStream)
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                val envelope = try { JSONObject(responseText) } catch (_: Exception) {
                    JSONObject().put("error", JSONObject().put("message", "Firebase callable returned an invalid response ($status)."))
                }
                if (status !in 200..299) {
                    val error = envelope.optJSONObject("error")
                    throw IllegalStateException(
                        error?.optString("message").orEmpty().ifBlank {
                            envelope.optString("error").ifBlank { "Firebase verification failed ($status)." }
                        }
                    )
                }
                envelope.optJSONObject("result")
                    ?: throw IllegalStateException(
                        envelope.optJSONObject("error")?.optString("message")
                            ?.ifBlank { "Firebase callable did not return a result." }
                            ?: "Firebase callable did not return a result."
                    )
            } finally {
                connection.disconnect()
            }
        }
    }

    private suspend fun verifyMerchantStaffSession(
        user: FirebaseUser,
        code: String
    ): NativeShopSession {
        val email = user.email?.trim()?.lowercase().orEmpty()
        require(user.isEmailVerified && email == NativeShopAccessPolicy.merchantEmailForCode(code)) {
            "Merchant Code account does not match the verified Firebase identity."
        }
        val response = workerPost(
            "/staff/verify-login",
            JSONObject().put("code", code)
        )
        require(response.optString("uid") == user.uid && response.optString("email").equals(email, true)) {
            "Merchant Code identity does not match the signed-in Firebase account."
        }
        val shopId = response.optString("shopId").trim()
        val roleText = response.optString("role").trim().lowercase()
        val role = when (roleText) {
            "manager" -> NativeShopRole.MANAGER
            "cashier" -> NativeShopRole.CASHIER
            "employee" -> NativeShopRole.EMPLOYEE
            else -> throw SecurityException("Merchant Code role is not supported.")
        }
        val expiryText = response.optString("licenseExpiresAt")
        val expiry = runCatching { java.time.Instant.parse(expiryText).toEpochMilli() }.getOrDefault(0L)
        require(shopId.isNotBlank() && expiry > System.currentTimeMillis()) {
            "The shop license is inactive or expired."
        }
        val snapshot = NativeAccessSnapshot(
            uid = user.uid,
            email = email,
            emailVerified = user.isEmailVerified,
            providerId = "password",
            shopId = shopId,
            role = roleText,
            membershipUid = user.uid,
            membershipShopId = shopId,
            membershipRole = roleText,
            membershipStatus = "active",
            licenseActive = true,
            merchantCodeAuthenticated = true,
            merchantStaff = true,
            merchantCode = code,
            merchantCodeHash = NativeShopAccessPolicy.merchantCodeHash(code)
        )
        return NativeShopAccessPolicy.resolve(snapshot)
            ?: throw SecurityException("Merchant Code access is no longer active.")
    }

    private fun requireAuth(): FirebaseAuth {
        return auth ?: throw IllegalStateException(initializationError ?: "Firebase is not configured.")
    }

    private suspend fun resolveSignedInUser(
        user: FirebaseUser,
        merchantCode: String?,
        source: Source = Source.SERVER,
        allowOwnerProvisioning: Boolean = true,
        shopIdOverride: String? = null
    ): NativeShopSession {
        val email = user.email?.trim()?.lowercase().orEmpty()
        require(user.isEmailVerified && email.isNotBlank()) {
            "A verified email address is required for Native AK Sale sign-in."
        }

        // Use Firebase's cached, still-valid ID token. Firebase refreshes it
        // automatically only when necessary; forcing a refresh on every launch
        // added a full network round-trip to every login.
        val tokenResult = user.getIdToken(false).await()
        val firebaseClaims = tokenResult.claims["firebase"] as? Map<*, *>
        val provider = firebaseClaims?.get("sign_in_provider") as? String
            ?: user.providerData.firstOrNull { it.providerId == "google.com" }?.providerId
            ?: ""

        if (email == NativeShopAccessPolicy.PLATFORM_OWNER_EMAIL) {
            val snapshot = NativeAccessSnapshot(
                uid = user.uid,
                email = email,
                emailVerified = user.isEmailVerified,
                providerId = provider,
                shopId = user.uid,
                role = "owner",
                licenseActive = true
            )
            return NativeShopAccessPolicy.resolve(snapshot)
                ?: throw SecurityException("Platform Owner must use the verified Google account.")
        }

        if (provider == "password") {
            val code = merchantCode ?: Regex("^staff\\.([a-f0-9]{12})@akstaff\\.app$")
                .matchEntire(email)?.groupValues?.getOrNull(1)?.uppercase()
            require(!code.isNullOrBlank()) {
                "Shop owners must sign in with Google. Staff must use the 12-character Merchant Code."
            }
            return verifyMerchantStaffSession(user, code)
        }
        require(provider == "google.com") {
            "Shop owners must sign in with a verified Google account."
        }

        val database = firestore ?: throw IllegalStateException("Firestore client is unavailable.")
        val tokenShopId = shopIdOverride?.trim().orEmpty()
            .ifBlank { (tokenResult.claims["shopId"] as? String)?.trim().orEmpty() }
        val shopIdHint = tokenShopId.ifBlank { user.uid }

        // Fetch membership and the most likely tenant license concurrently.
        // Primary owners use their UID as the shop ID; invited secondary members
        // receive the tenant ID in their trusted Firebase custom claim.
        val (memberSnapshot, hintedLicenseSnapshot) = coroutineScope {
            val membership = async {
                database.collection("shopMembers").document(user.uid).get(source).await()
            }
            val license = async {
                database.collection("licenses").document(shopIdHint).get(source).await()
            }
            membership.await() to license.await()
        }

        val member = memberSnapshot.data.orEmpty()
        val membershipExists = memberSnapshot.exists()
        val memberShopId = (member["shopId"] as? String).orEmpty().trim()
        val shopId = memberShopId.ifBlank { shopIdHint }
        val role = (member["role"] as? String).orEmpty().ifBlank {
            (tokenResult.claims["shopRole"] as? String).orEmpty().ifBlank { "owner" }
        }
        val status = member["status"] as? String

        if (tokenShopId.isNotBlank() && shopId != tokenShopId) {
            throw SecurityException("The account's Google shop claim does not match its active membership.")
        }
        if (membershipExists) {
            require(status == "active") { "Shop membership is suspended or removed." }
            require((member["email"] as? String)?.equals(email, ignoreCase = true) == true) {
                "Authenticated email does not match the shop membership."
            }
            require(member["merchantStaff"] != true) {
                "Merchant Code staff must use the Merchant Code login."
            }
        } else {
            require(shopId == user.uid && role == "owner") {
                "An active shop membership or primary shop-owner identity is required."
            }
        }

        val licenseSnapshot = if (shopId == shopIdHint) {
            hintedLicenseSnapshot
        } else {
            database.collection("licenses").document(shopId).get(source).await()
        }
        val expiresAt = licenseSnapshot.getTimestamp("expiresAt")?.toDate()
        val licenseActive = licenseSnapshot.exists() &&
            licenseSnapshot.getString("status") == "active" &&
            expiresAt != null &&
            expiresAt.after(java.util.Date())

        if (!licenseActive && allowOwnerProvisioning && !membershipExists && shopId == user.uid) {
            // First Google verification for a Platform-Owner-approved invitation.
            // The Spark-compatible Firestore transaction claims the approved invite,
            // creates or links the licensed shop, and atomically reserves capacity.
            val claimedShopId = claimGoogleOwnerInvitation(user).trim()
            require(claimedShopId.isNotBlank()) { "The shop invitation returned an invalid shop ID." }
            return resolveSignedInUser(
                user = user,
                merchantCode = null,
                source = Source.SERVER,
                allowOwnerProvisioning = false,
                shopIdOverride = claimedShopId
            )
        }

        val snapshot = NativeAccessSnapshot(
            uid = user.uid,
            email = email,
            emailVerified = user.isEmailVerified,
            providerId = provider,
            shopId = shopId,
            role = role,
            membershipUid = if (membershipExists) user.uid else null,
            membershipShopId = if (membershipExists) shopId else null,
            membershipRole = if (membershipExists) role else null,
            membershipStatus = status,
            licenseActive = licenseActive,
            merchantCodeAuthenticated = false,
            merchantStaff = member["merchantStaff"] == true
        )

        return NativeShopAccessPolicy.resolve(snapshot)
            ?: throw SecurityException("This Google account has no active permission for the selected shop.")
    }

    companion object {
        private const val NATIVE_FIREBASE_APP_NAME = "AKSaleNative"
        private const val WORKER_BASE_URL = "https://ak-sale-backend.painglin102.workers.dev"
    }
}

data class NativeCatalogSyncResult(
    val uploaded: Int,
    val downloaded: Int,
    val conflicts: Int,
    val pending: Int,
    val pullSkippedForNewLocalChanges: Boolean
)

data class ProvisionedMerchantStaff(
    val uid: String,
    val code: String,
    val name: String,
    val role: String,
    val slot: Int
)

data class MerchantStaffMember(
    val uid: String,
    val name: String,
    val role: String,
    val status: String
)
