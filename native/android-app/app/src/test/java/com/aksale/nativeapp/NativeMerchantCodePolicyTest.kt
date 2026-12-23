package com.aksale.nativeapp

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeMerchantCodePolicyTest {
    @Test
    fun validMerchantCodeMapsToDeterministicStaffIdentity() {
        val code = "A1B2C3D4E5F6"
        assertEquals("staff.a1b2c3d4e5f6@akstaff.app", NativeShopAccessPolicy.merchantEmailForCode(code))
        assertTrue(
            NativeShopAccessPolicy.verifyMerchantCode(
                code,
                "staff.a1b2c3d4e5f6@akstaff.app",
                NativeShopAccessPolicy.merchantCodeHash(code)!!
            )
        )
    }

    @Test
    fun merchantCodeIsCaseInsensitiveButIdentityMustMatch() {
        val code = "A1B2C3D4E5F6"
        val hash = NativeShopAccessPolicy.merchantCodeHash(code)!!
        assertTrue(NativeShopAccessPolicy.verifyMerchantCode(code.lowercase(), "STAFF.a1b2c3d4e5f6@AKSTAFF.APP", hash))
        assertFalse(NativeShopAccessPolicy.verifyMerchantCode(code, "staff.000000000000@akstaff.app", hash))
        assertFalse(NativeShopAccessPolicy.verifyMerchantCode(code, "staff.a1b2c3d4e5f6@akstaff.app", "0".repeat(64)))
    }

    @Test
    fun invalidLengthOrNonHexCodeIsRejected() {
        assertNull(NativeShopAccessPolicy.merchantEmailForCode("A1B2C3"))
        assertNull(NativeShopAccessPolicy.merchantEmailForCode("A1B2C3D4E5G6"))
        assertNull(NativeShopAccessPolicy.merchantCodeHash("A1B2C3D4E5G6"))
    }

    @Test
    fun codeHashIsNotThePlainMerchantCode() {
        val code = "A1B2C3D4E5F6"
        val hash = NativeShopAccessPolicy.merchantCodeHash(code)!!
        assertEquals(64, hash.length)
        assertFalse(hash.equals(code, ignoreCase = true))
    }
}
