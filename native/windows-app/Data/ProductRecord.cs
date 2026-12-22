namespace AKSale.Native.Windows.Data;

public sealed record ProductRecord(
    string Id,
    string ShopId,
    string Name,
    string Sku,
    string Barcode,
    string Category,
    string Unit,
    long StockMilli,
    long AlertMilli,
    string CurrencyCode,
    long RetailPriceMinor,
    long WholesalePriceMinor,
    long CostPriceMinor,
    string ImageUrl,
    string ImagePath,
    bool Archived,
    long UpdatedAtMillis)
{
    public string StockText
    {
        get
        {
            var whole = StockMilli / 1000L;
            var fractional = Math.Abs(StockMilli % 1000L).ToString("D3").TrimEnd('0');
            return fractional.Length == 0 ? whole.ToString() : $"{whole}.{fractional}";
        }
    }

    public string RetailText => CurrencyCode == "CNY" ? $"¥{RetailPriceMinor / 100m:N2}" : $"{RetailPriceMinor:N0} MMK";
    public string SkuText => $"SKU: {Sku}";
}


public sealed record SyncOutboxRecord(
    string OperationId,
    string ShopId,
    string EntityType,
    string EntityId,
    string OperationType,
    string PayloadJson,
    string Status,
    int Attempts,
    long CreatedAtMillis,
    string? LastError);


public enum NativeAuthMethod
{
    Google,
    MerchantCode
}

public enum NativeShopRole
{
    PlatformOwner,
    Owner,
    Manager,
    Cashier,
    Employee
}

public sealed record NativeAccessSnapshot(
    string Uid,
    string Email,
    bool EmailVerified,
    string ProviderId,
    string ShopId,
    string Role,
    string? MembershipUid,
    string? MembershipShopId,
    string? MembershipRole,
    string? MembershipStatus,
    bool LicenseActive,
    bool MerchantCodeAuthenticated = false,
    bool MerchantStaff = false,
    string? MerchantCode = null,
    string? MerchantCodeHash = null);

public sealed record NativeShopSession(
    string Uid,
    string ShopId,
    NativeShopRole Role,
    NativeAuthMethod AuthMethod,
    bool LicenseActive);

/// <summary>
/// Client-side capability projection only. Firestore Rules and trusted callables
/// remain authoritative and must re-check every remote operation.
/// </summary>
public static class NativeShopAccessPolicy
{
    public const string PlatformOwnerEmail = "painglin102@gmail.com";

    public static NativeShopSession? Resolve(NativeAccessSnapshot snapshot)
    {
        var uid = snapshot.Uid.Trim();
        var email = snapshot.Email.Trim();
        var shopId = snapshot.ShopId.Trim();
        if (uid.Length == 0 || shopId.Length == 0) return null;

        if (string.Equals(email, PlatformOwnerEmail, StringComparison.OrdinalIgnoreCase))
        {
            if (!snapshot.EmailVerified ||
                !string.Equals(snapshot.ProviderId, "google.com", StringComparison.Ordinal) ||
                snapshot.MerchantCodeAuthenticated ||
                !string.Equals(shopId, uid, StringComparison.Ordinal))
                return null;

            return new NativeShopSession(uid, uid, NativeShopRole.PlatformOwner, NativeAuthMethod.Google, true);
        }

        if (snapshot.MerchantStaff && !snapshot.MerchantCodeAuthenticated) return null;

        if (snapshot.MerchantCodeAuthenticated)
        {
            if (!snapshot.EmailVerified ||
                !string.Equals(snapshot.ProviderId, "password", StringComparison.Ordinal) ||
                !snapshot.MerchantStaff ||
                !VerifyMerchantCode(snapshot.MerchantCode ?? "", email, snapshot.MerchantCodeHash ?? "") ||
                !string.Equals(snapshot.MembershipUid, uid, StringComparison.Ordinal) ||
                !string.Equals(snapshot.MembershipShopId, shopId, StringComparison.Ordinal) ||
                !string.Equals(snapshot.MembershipStatus, "active", StringComparison.Ordinal) ||
                !snapshot.LicenseActive)
                return null;

            if (!TryParseRole(snapshot.MembershipRole ?? snapshot.Role, out var merchantRole) ||
                merchantRole is not (NativeShopRole.Manager or NativeShopRole.Cashier or NativeShopRole.Employee))
                return null;

            return new NativeShopSession(uid, shopId, merchantRole, NativeAuthMethod.MerchantCode, true);
        }

        if (!snapshot.EmailVerified ||
            !string.Equals(snapshot.ProviderId, "google.com", StringComparison.Ordinal) ||
            !snapshot.LicenseActive ||
            !TryParseRole(snapshot.Role, out var role) ||
            role == NativeShopRole.PlatformOwner)
            return null;

        if (role == NativeShopRole.Owner && string.Equals(uid, shopId, StringComparison.Ordinal))
            return new NativeShopSession(uid, shopId, role, NativeAuthMethod.Google, true);

        if (!string.Equals(snapshot.MembershipUid, uid, StringComparison.Ordinal) ||
            !string.Equals(snapshot.MembershipShopId, shopId, StringComparison.Ordinal) ||
            !string.Equals(snapshot.MembershipRole, ToRoleText(role), StringComparison.Ordinal) ||
            !string.Equals(snapshot.MembershipStatus, "active", StringComparison.Ordinal))
            return null;

        return new NativeShopSession(uid, shopId, role, NativeAuthMethod.Google, true);
    }

    public static string? MerchantEmailForCode(string code)
    {
        var normalized = code.Trim().ToUpperInvariant();
        if (!System.Text.RegularExpressions.Regex.IsMatch(normalized, "^[A-F0-9]{12}$")) return null;
        return "staff." + normalized.ToLowerInvariant() + "@akstaff.app";
    }

    public static string? MerchantCodeHash(string code)
    {
        var normalized = code.Trim().ToUpperInvariant();
        if (!System.Text.RegularExpressions.Regex.IsMatch(normalized, "^[A-F0-9]{12}$")) return null;
        var bytes = System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(normalized));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    public static bool VerifyMerchantCode(string code, string email, string storedHash)
    {
        var expectedEmail = MerchantEmailForCode(code);
        var expectedHash = MerchantCodeHash(code);
        return expectedEmail is not null && expectedHash is not null &&
            string.Equals(email.Trim(), expectedEmail, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(storedHash.Trim(), expectedHash, StringComparison.OrdinalIgnoreCase);
    }

    public static bool CanRead(NativeShopRole role, string collection) => collection switch
    {
        "products" or "sales" or "settings" => role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or
            NativeShopRole.Manager or NativeShopRole.Cashier or NativeShopRole.Employee,
        "purchases" or "expenses" or "adCampaigns" or "productCosts" or "saleCosts" or
            "stocktakes" or "stockMovements" or "refunds" or "cashClosings" or "auditLogs" or "supportReports" =>
            role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager,
        "people" or "payments" => role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or
            NativeShopRole.Manager or NativeShopRole.Cashier,
        _ => false
    };

    public static bool CanCreate(NativeShopRole role, string collection) => collection switch
    {
        "products" or "purchases" or "payments" or "settings" or "expenses" or "adCampaigns" or
            "productCosts" or "saleCosts" or "stocktakes" or "stockMovements" or "refunds" or "cashClosings" =>
            role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager,
        "sales" => role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager or
            NativeShopRole.Cashier or NativeShopRole.Employee,
        "people" => role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager or NativeShopRole.Cashier,
        "auditLogs" or "supportReports" => role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or
            NativeShopRole.Manager or NativeShopRole.Cashier or NativeShopRole.Employee,
        _ => false
    };

    public static bool CanUpdate(NativeShopRole role, string collection, ISet<string> changedFields)
    {
        if (collection == "products")
        {
            return role switch
            {
                NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager => true,
                NativeShopRole.Cashier or NativeShopRole.Employee =>
                    changedFields.Count > 0 && changedFields.All(x => x == "stock"),
                _ => false
            };
        }

        if (collection is "sales" or "purchases" or "payments" or "settings" or "expenses" or
            "adCampaigns" or "productCosts" or "saleCosts")
            return role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager;

        if (collection == "people")
            return role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager or NativeShopRole.Cashier;

        return role is NativeShopRole.PlatformOwner or NativeShopRole.Owner;
    }

    public static bool CanDelete(NativeShopRole role, string collection) =>
        role is NativeShopRole.PlatformOwner or NativeShopRole.Owner ||
        (role == NativeShopRole.Manager && collection is "products" or "purchases" or "people" or "payments" or
            "expenses" or "productCosts" or "saleCosts" or "adCampaigns");

    public static bool CanCreateStockMovement(NativeShopRole role, string type, double quantity) =>
        role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager ||
        (role is NativeShopRole.Cashier or NativeShopRole.Employee && type == "SALE_OUT" && quantity < 0);

    public static bool CanApplySaleDiscount(NativeShopRole role, double discount) =>
        role is not (NativeShopRole.Cashier or NativeShopRole.Employee) || discount == 0.0;

    public static bool CanWriteWorkspaceMeta(NativeShopRole role) =>
        role is NativeShopRole.PlatformOwner or NativeShopRole.Owner or NativeShopRole.Manager or NativeShopRole.Cashier;

    /// <summary>Callable versioned workspace is distinct from direct POS collection Rules.</summary>
    public static bool CanWriteVersionedWorkspace(NativeShopRole role, string collection) => role switch
    {
        NativeShopRole.PlatformOwner or NativeShopRole.Owner =>
            collection is "products" or "sales" or "purchases" or "people" or "payments" or "expenses",
        NativeShopRole.Cashier => collection is "products" or "sales" or "people" or "payments",
        NativeShopRole.Employee => collection is "products" or "sales" or "payments",
        _ => false
    };

    private static bool TryParseRole(string value, out NativeShopRole role)
    {
        role = value.Trim().ToLowerInvariant() switch
        {
            "owner" => NativeShopRole.Owner,
            "manager" => NativeShopRole.Manager,
            "cashier" => NativeShopRole.Cashier,
            "employee" => NativeShopRole.Employee,
            _ => NativeShopRole.PlatformOwner
        };
        return value.Trim().ToLowerInvariant() is "owner" or "manager" or "cashier" or "employee";
    }

    private static string ToRoleText(NativeShopRole role) => role switch
    {
        NativeShopRole.Owner => "owner",
        NativeShopRole.Manager => "manager",
        NativeShopRole.Cashier => "cashier",
        NativeShopRole.Employee => "employee",
        _ => "platform_owner"
    };
}
