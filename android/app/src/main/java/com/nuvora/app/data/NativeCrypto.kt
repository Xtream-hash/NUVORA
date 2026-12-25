package com.nuvora.app.data

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature
import java.security.SecureRandom
import java.security.MessageDigest
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class NativeCrypto(private val accountId: String) {
    private val rsaAlias = "com.nuvora.app.rsa.$accountId"
    private val localAesAlias = "com.nuvora.app.local.$accountId"

    fun fingerprint(publicKey: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest(Base64.decode(publicKey, Base64.NO_WRAP))
            .joinToString("") { "%02X".format(it.toInt() and 0xFF) }

    fun publicKey(): String {
        val store = keyStore()
        if (!store.containsAlias(rsaAlias)) {
            val generator = KeyPairGenerator.getInstance("RSA", "AndroidKeyStore")
            generator.initialize(
                KeyGenParameterSpec.Builder(
                    rsaAlias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT or
                        KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY,
                )
                    .setKeySize(2048)
                    .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA1)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
                    .build(),
            )
            generator.generateKeyPair()
        }
        return Base64.encodeToString(store.getCertificate(rsaAlias).publicKey.encoded, Base64.NO_WRAP)
    }

    fun encryptFor(
        publicKey: String,
        messageId: String,
        recipientId: String,
        plaintext: String,
        contextId: String? = null,
    ): NativeEnvelope {
        val remoteKey = KeyFactory.getInstance("RSA").generatePublic(
            X509EncodedKeySpec(Base64.decode(publicKey, Base64.NO_WRAP)),
        )
        val aesGenerator = KeyGenerator.getInstance("AES")
        aesGenerator.init(256)
        val messageKey = aesGenerator.generateKey()
        val iv = ByteArray(12).also(SecureRandom()::nextBytes)
        val contentCipher = Cipher.getInstance("AES/GCM/NoPadding")
        contentCipher.init(Cipher.ENCRYPT_MODE, messageKey, GCMParameterSpec(128, iv))
        contentCipher.updateAAD(messageId.toByteArray(Charsets.UTF_8))
        val encryptedContent = contentCipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))

        val keyCipher = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding")
        keyCipher.init(Cipher.ENCRYPT_MODE, remoteKey)
        val encryptedKey = keyCipher.doFinal(messageKey.encoded)
        val unsigned = NativeEnvelope(
            key = Base64.encodeToString(encryptedKey, Base64.NO_WRAP),
            iv = Base64.encodeToString(iv, Base64.NO_WRAP),
            ciphertext = Base64.encodeToString(encryptedContent, Base64.NO_WRAP),
            senderSignature = "",
            contextId = contextId,
        )
        val signer = Signature.getInstance("SHA256withRSA")
        signer.initSign(privateKey())
        signer.update(signaturePayload(messageId, recipientId, unsigned))
        return unsigned.copy(senderSignature = Base64.encodeToString(signer.sign(), Base64.NO_WRAP))
    }

    fun decrypt(
        envelope: NativeEnvelope,
        messageId: String,
        recipientId: String,
        senderPublicKey: String,
        contextId: String? = null,
    ): String {
        val publicKey = KeyFactory.getInstance("RSA").generatePublic(
            X509EncodedKeySpec(Base64.decode(senderPublicKey, Base64.NO_WRAP)),
        )
        val verifier = Signature.getInstance("SHA256withRSA")
        verifier.initVerify(publicKey)
        if (envelope.contextId != contextId) {
            throw SecurityException("The encrypted message belongs to a different conversation.")
        }
        verifier.update(
            signaturePayload(
                messageId,
                recipientId,
                envelope.copy(senderSignature = ""),
            ),
        )
        if (!verifier.verify(Base64.decode(envelope.senderSignature, Base64.NO_WRAP))) {
            throw SecurityException("Message signature verification failed; it was not saved or acknowledged.")
        }
        val privateKey = privateKey()
        val keyCipher = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding")
        keyCipher.init(Cipher.DECRYPT_MODE, privateKey)
        val keyBytes = keyCipher.doFinal(Base64.decode(envelope.key, Base64.NO_WRAP))
        val key = javax.crypto.spec.SecretKeySpec(keyBytes, "AES")

        val contentCipher = Cipher.getInstance("AES/GCM/NoPadding")
        contentCipher.init(
            Cipher.DECRYPT_MODE,
            key,
            GCMParameterSpec(128, Base64.decode(envelope.iv, Base64.NO_WRAP)),
        )
        contentCipher.updateAAD(messageId.toByteArray(Charsets.UTF_8))
        return contentCipher.doFinal(Base64.decode(envelope.ciphertext, Base64.NO_WRAP))
            .toString(Charsets.UTF_8)
    }

    fun protectLocal(plaintext: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, localKey())
        val encrypted = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv + encrypted, Base64.NO_WRAP)
    }

    fun revealLocal(ciphertext: String): String {
        val payload = Base64.decode(ciphertext, Base64.NO_WRAP)
        require(payload.size > 12) { "The local message cache entry is invalid." }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.DECRYPT_MODE,
            localKey(),
            GCMParameterSpec(128, payload.copyOfRange(0, 12)),
        )
        return cipher.doFinal(payload.copyOfRange(12, payload.size)).toString(Charsets.UTF_8)
    }

    private fun localKey(): SecretKey {
        val store = keyStore()
        (store.getKey(localAesAlias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                localAesAlias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }

    private fun privateKey(): java.security.PrivateKey =
        (keyStore().getKey(rsaAlias, null) as? java.security.PrivateKey)
            ?: error("This device does not have the private key for this message.")

    private fun signaturePayload(messageId: String, recipientId: String, envelope: NativeEnvelope): ByteArray =
        (if (envelope.contextId == null) {
            listOf(
                "NUVORA-ENVELOPE-1",
                messageId,
                recipientId,
                envelope.version.toString(),
                envelope.algorithm,
                envelope.key,
                envelope.iv,
                envelope.ciphertext,
            )
        } else {
            listOf(
                "NUVORA-GROUP-ENVELOPE-1",
                envelope.contextId,
                messageId,
                recipientId,
                envelope.version.toString(),
                envelope.algorithm,
                envelope.key,
                envelope.iv,
                envelope.ciphertext,
            )
        }).joinToString("\n").toByteArray(Charsets.UTF_8)

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
}
