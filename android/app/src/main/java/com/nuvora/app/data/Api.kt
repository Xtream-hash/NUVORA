package com.nuvora.app.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.google.gson.annotations.SerializedName
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.flow.first
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST

private val Context.sessionDataStore by preferencesDataStore(name = "nuvora_session")

data class Credentials(val username: String, val password: String)
data class Registration(
    val username: String,
    val nickname: String,
    val password: String,
    val termsAccepted: Boolean = true,
    val privacyAccepted: Boolean = true,
    val guidelinesAccepted: Boolean = true,
)

data class Account(
    val id: String,
    val username: String,
    val nickname: String,
    val token: String,
    @SerializedName("photo_url") val photoUrl: String? = null,
)

data class Conversation(
    val id: String,
    val nickname: String,
    @SerializedName("last_message_at") val lastMessageAt: String? = null,
    @SerializedName("photo_url") val photoUrl: String? = null,
)

interface MessagingApi {
    @POST("api/login")
    suspend fun login(@Body credentials: Credentials): Account

    @POST("api/users")
    suspend fun register(@Body registration: Registration): Account

    @GET("api/conversations")
    suspend fun conversations(@Header("Authorization") authorization: String): List<Conversation>
}

data class StoredSession(val token: String, val nickname: String)

class SessionStore(private val context: Context) {
    private val tokenKey = stringPreferencesKey("encrypted_token")
    private val nicknameKey = stringPreferencesKey("nickname")
    private val keyAlias = "com.nuvora.app.session"

    suspend fun save(account: Account) {
        val encrypted = encrypt(account.token.toByteArray(Charsets.UTF_8))
        context.sessionDataStore.edit { preferences ->
            preferences[tokenKey] = Base64.encodeToString(encrypted, Base64.NO_WRAP)
            preferences[nicknameKey] = account.nickname
        }
    }

    suspend fun restore(): StoredSession? {
        val preferences = context.sessionDataStore.data.first()
        val encoded = preferences[tokenKey] ?: return null
        return try {
            val encrypted = Base64.decode(encoded, Base64.NO_WRAP)
            val token = decrypt(encrypted).toString(Charsets.UTF_8)
            StoredSession(token, preferences[nicknameKey].orEmpty())
        } catch (_: GeneralSecurityException) {
            clear()
            null
        } catch (_: IllegalArgumentException) {
            clear()
            null
        }
    }

    suspend fun clear() {
        context.sessionDataStore.edit { it.clear() }
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (keyStore.containsAlias(keyAlias)) keyStore.deleteEntry(keyAlias)
    }

    private fun encrypt(plaintext: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val encrypted = cipher.doFinal(plaintext)
        return cipher.iv + encrypted
    }

    private fun decrypt(payload: ByteArray): ByteArray {
        require(payload.size > 12) { "Stored session data is invalid." }
        val iv = payload.copyOfRange(0, 12)
        val encrypted = payload.copyOfRange(12, payload.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
        return cipher.doFinal(encrypted)
    }

    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(keyAlias, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                keyAlias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }
}

class AuthRepository(
    private val api: MessagingApi,
    private val sessionStore: SessionStore,
) {
    suspend fun login(username: String, password: String): Account =
        api.login(Credentials(username, password)).also { sessionStore.save(it) }

    suspend fun register(username: String, nickname: String, password: String): Account =
        api.register(Registration(username, nickname, password)).also { sessionStore.save(it) }

    suspend fun restoreSession(): StoredSession? = sessionStore.restore()

    suspend fun conversations(token: String): List<Conversation> =
        api.conversations("Bearer $token")

    suspend fun logout() = sessionStore.clear()
}

object ApiClient {
    private const val BASE_URL = "https://noor-chat-80n1.onrender.com/"

    fun create(sessionStore: SessionStore): AuthRepository {
        val client = OkHttpClient.Builder().build()
        val api = Retrofit.Builder()
            .baseUrl(BASE_URL)
            .client(client)
            .addConverterFactory(GsonConverterFactory.create())
            .build()
            .create(MessagingApi::class.java)
        return AuthRepository(api, sessionStore)
    }
}
