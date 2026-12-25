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
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.PUT
import retrofit2.http.Query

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

data class UserProfile(
    val id: String,
    val username: String,
    val nickname: String,
    @SerializedName("photo_url") val photoUrl: String? = null,
    val online: Boolean? = null,
    @SerializedName("last_seen_at") val lastSeenAt: String? = null,
    val encryptionFingerprint: String? = null,
    @SerializedName("native_key_registered") val nativeKeyRegistered: Boolean = false,
    val role: String? = null,
)

data class Conversation(
    val id: String,
    val nickname: String,
    val username: String? = null,
    @SerializedName("last_message_at") val lastMessageAt: String? = null,
    @SerializedName("photo_url") val photoUrl: String? = null,
    val online: Boolean? = null,
    @SerializedName("last_seen_at") val lastSeenAt: String? = null,
)

data class NativeEnvelope(
    val version: Int = 1,
    val algorithm: String = "RSA-OAEP-256+A256GCM",
    val key: String,
    val iv: String,
    val ciphertext: String,
    @SerializedName("sender_signature") val senderSignature: String,
    @SerializedName("context_id") val contextId: String? = null,
)

data class QueuedMessage(
    val messageId: String,
    val recipientId: String,
    val envelope: NativeEnvelope,
)

data class InboxItem(
    val id: String,
    @SerializedName("sender_id") val senderId: String,
    @SerializedName("encrypted_envelope") val envelope: NativeEnvelope,
    @SerializedName("created_at") val createdAt: String,
    @SerializedName("conversation_id") val conversationId: String? = null,
    @SerializedName("conversation_type") val conversationType: String = "direct",
)

data class GroupRecipientEnvelope(val recipientId: String, val envelope: NativeEnvelope)
data class GroupQueuedMessage(val messageId: String, val envelopes: List<GroupRecipientEnvelope>)

data class DeliveryReceipt(
    @SerializedName("message_id") val messageId: String,
    @SerializedName("recipient_id") val recipientId: String,
    val status: String,
    val at: String,
)

data class MessageIds(val messageIds: List<String>)
data class PublicKeyRequest(val publicKey: String)
data class PublicKeyResponse(
    @SerializedName("public_key") val publicKey: String,
    val online: Boolean?,
    @SerializedName("last_seen_at") val lastSeenAt: String?,
)
data class PrivacySettings(
    @SerializedName("show_last_seen") val showLastSeen: Boolean,
)
data class PrivacySettingsUpdate(val showLastSeen: Boolean)
data class RecoveryRequest(val username: String, val recoveryEmail: String, val details: String)
data class RecoveryReset(val username: String, val resetToken: String, val password: String)
data class PhotoUpload(val mediaType: String, val base64: String)
data class PhotoResponse(@SerializedName("photo_url") val photoUrl: String?)

data class GroupChat(
    val id: String,
    val name: String,
    @SerializedName("owner_id") val ownerId: String? = null,
    @SerializedName("member_count") val memberCount: Int = 0,
    @SerializedName("is_member") val isMember: Boolean? = null,
    @SerializedName("photo_url") val photoUrl: String? = null,
)

data class GroupCreateRequest(
    val name: String,
    val photoType: String,
    val photoBase64: String,
    val memberIds: List<String>,
)

data class GroupSearchResponse(
    val id: String,
    val name: String,
    @SerializedName("member_count") val memberCount: Int = 0,
    @SerializedName("is_member") val isMember: Boolean = false,
    @SerializedName("photo_url") val photoUrl: String? = null,
)

data class ChannelChat(
    val id: String,
    val name: String,
    val description: String = "",
    @SerializedName("is_public") val isPublic: Boolean,
    @SerializedName("owner_id") val ownerId: String,
    val role: String,
    @SerializedName("subscriber_count") val subscriberCount: Int = 0,
)

data class ChannelSearchResponse(
    val id: String,
    val name: String,
    val description: String = "",
    @SerializedName("owner_id") val ownerId: String,
    @SerializedName("subscriber_count") val subscriberCount: Int = 0,
    @SerializedName("is_subscribed") val isSubscribed: Boolean = false,
)

data class ChannelCreateRequest(
    val name: String,
    val description: String,
    val isPublic: Boolean,
    val memberIds: List<String> = emptyList(),
)

data class ChannelInvitations(val userIds: List<String>)

data class NotificationItem(
    val id: String,
    val body: String,
    @SerializedName("created_at") val createdAt: String,
)

data class RegisteredResponse(val registered: Boolean = false)
data class AcknowledgedResponse(val acknowledged: Int = 0)

interface MessagingApi {
    @POST("api/login")
    suspend fun login(@Body credentials: Credentials): Account

    @POST("api/users")
    suspend fun register(@Body registration: Registration): Account

    @POST("api/logout")
    suspend fun logout(@Header("Authorization") authorization: String): Map<String, Boolean>

    @POST("api/password-reset-requests")
    suspend fun requestRecovery(@Body request: RecoveryRequest): Map<String, String>

    @POST("api/password-reset")
    suspend fun resetPassword(@Body request: RecoveryReset): Account

    @GET("api/me")
    suspend fun me(@Header("Authorization") authorization: String): UserProfile

    @PUT("api/me/photo")
    suspend fun updatePhoto(
        @Header("Authorization") authorization: String,
        @Body photo: PhotoUpload,
    ): PhotoResponse

    @GET("api/conversations")
    suspend fun conversations(@Header("Authorization") authorization: String): List<Conversation>

    @GET("api/users/search/{username}")
    suspend fun findUser(
        @Header("Authorization") authorization: String,
        @Path("username") username: String,
    ): UserProfile

    @GET("api/users/{userId}")
    suspend fun userById(
        @Header("Authorization") authorization: String,
        @Path("userId") userId: String,
    ): UserProfile

    @GET("api/native/users/{userId}/key")
    suspend fun getPublicKey(
        @Header("Authorization") authorization: String,
        @Path("userId") userId: String,
    ): PublicKeyResponse

    @PUT("api/native/key")
    suspend fun registerPublicKey(
        @Header("Authorization") authorization: String,
        @Body request: PublicKeyRequest,
    ): RegisteredResponse

    @POST("api/native/messages")
    suspend fun sendEncrypted(
        @Header("Authorization") authorization: String,
        @Body message: QueuedMessage,
    ): Map<String, String>

    @POST("api/native/groups/{groupId}/messages")
    suspend fun sendEncryptedGroupMessage(
        @Header("Authorization") authorization: String,
        @Path("groupId") groupId: String,
        @Body message: GroupQueuedMessage,
    ): Map<String, String>

    @POST("api/native/channels/{channelId}/messages")
    suspend fun sendEncryptedChannelMessage(
        @Header("Authorization") authorization: String,
        @Path("channelId") channelId: String,
        @Body message: GroupQueuedMessage,
    ): Map<String, String>

    @GET("api/native/inbox")
    suspend fun inbox(@Header("Authorization") authorization: String): List<InboxItem>

    @POST("api/native/messages/{messageId}/delivered")
    suspend fun markDelivered(
        @Header("Authorization") authorization: String,
        @Path("messageId") messageId: String,
    ): Map<String, Boolean>

    @POST("api/native/messages/{messageId}/read")
    suspend fun markRead(
        @Header("Authorization") authorization: String,
        @Path("messageId") messageId: String,
    ): Map<String, Boolean>

    @GET("api/native/receipts")
    suspend fun receipts(@Header("Authorization") authorization: String): List<DeliveryReceipt>

    @POST("api/native/receipts/ack")
    suspend fun acknowledgeReceipts(
        @Header("Authorization") authorization: String,
        @Body ids: MessageIds,
    ): AcknowledgedResponse

    @POST("api/native/presence")
    suspend fun heartbeat(@Header("Authorization") authorization: String): Map<String, String>

    @GET("api/native/settings")
    suspend fun privacySettings(@Header("Authorization") authorization: String): PrivacySettings

    @PATCH("api/native/settings")
    suspend fun updatePrivacySettings(
        @Header("Authorization") authorization: String,
        @Body settings: PrivacySettingsUpdate,
    ): PrivacySettings

    @GET("api/groups")
    suspend fun groups(@Header("Authorization") authorization: String): List<GroupChat>

    @GET("api/groups/search")
    suspend fun searchGroups(
        @Header("Authorization") authorization: String,
        @Query("name") name: String,
    ): List<GroupSearchResponse>

    @POST("api/groups/{groupId}/join")
    suspend fun joinGroup(
        @Header("Authorization") authorization: String,
        @Path("groupId") groupId: String,
    ): GroupChat

    @GET("api/groups/{groupId}/members")
    suspend fun groupMembers(
        @Header("Authorization") authorization: String,
        @Path("groupId") groupId: String,
    ): List<UserProfile>

    @POST("api/groups")
    suspend fun createGroup(
        @Header("Authorization") authorization: String,
        @Body request: GroupCreateRequest,
    ): GroupChat

    @GET("api/channels")
    suspend fun channels(@Header("Authorization") authorization: String): List<ChannelChat>

    @GET("api/channels/search")
    suspend fun searchChannels(
        @Header("Authorization") authorization: String,
        @Query("name") name: String,
    ): List<ChannelSearchResponse>

    @POST("api/channels")
    suspend fun createChannel(
        @Header("Authorization") authorization: String,
        @Body request: ChannelCreateRequest,
    ): ChannelChat

    @POST("api/channels/{channelId}/subscribe")
    suspend fun subscribeChannel(
        @Header("Authorization") authorization: String,
        @Path("channelId") channelId: String,
    ): ChannelChat

    @POST("api/channels/{channelId}/invitations")
    suspend fun inviteToChannel(
        @Header("Authorization") authorization: String,
        @Path("channelId") channelId: String,
        @Body invitations: ChannelInvitations,
    ): Map<String, Int>

    @GET("api/channels/{channelId}/members")
    suspend fun channelMembers(
        @Header("Authorization") authorization: String,
        @Path("channelId") channelId: String,
    ): List<UserProfile>

    @GET("api/notifications")
    suspend fun notifications(@Header("Authorization") authorization: String): List<NotificationItem>
}

data class StoredSession(val id: String, val token: String, val username: String, val nickname: String)

class SessionStore(private val context: Context) {
    private val idKey = stringPreferencesKey("account_id")
    private val usernameKey = stringPreferencesKey("username")
    private val tokenKey = stringPreferencesKey("encrypted_token")
    private val nicknameKey = stringPreferencesKey("nickname")
    private val keyAlias = "com.nuvora.app.session"

    suspend fun save(account: Account) {
        val encrypted = encrypt(account.token.toByteArray(Charsets.UTF_8))
        context.sessionDataStore.edit { preferences ->
            preferences[idKey] = account.id
            preferences[usernameKey] = account.username
            preferences[tokenKey] = Base64.encodeToString(encrypted, Base64.NO_WRAP)
            preferences[nicknameKey] = account.nickname
        }
    }

    suspend fun restore(): StoredSession? {
        val preferences = context.sessionDataStore.data.first()
        val encoded = preferences[tokenKey] ?: return null
        return try {
            val token = decrypt(Base64.decode(encoded, Base64.NO_WRAP)).toString(Charsets.UTF_8)
            StoredSession(
                id = preferences[idKey] ?: return null,
                token = token,
                username = preferences[usernameKey].orEmpty(),
                nickname = preferences[nicknameKey].orEmpty(),
            )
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
        return cipher.iv + cipher.doFinal(plaintext)
    }

    private fun decrypt(payload: ByteArray): ByteArray {
        require(payload.size > 12) { "Stored session data is invalid." }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.DECRYPT_MODE,
            secretKey(),
            GCMParameterSpec(128, payload.copyOfRange(0, 12)),
        )
        return cipher.doFinal(payload.copyOfRange(12, payload.size))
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

    suspend fun register(username: String, nickname: String, password: String, accepted: Boolean): Account =
        api.register(
            Registration(
                username = username,
                nickname = nickname,
                password = password,
                termsAccepted = accepted,
                privacyAccepted = accepted,
                guidelinesAccepted = accepted,
            ),
        ).also { sessionStore.save(it) }

    suspend fun restoreSession(): StoredSession? = sessionStore.restore()

    suspend fun requestRecovery(username: String, email: String) {
        api.requestRecovery(RecoveryRequest(username, email, "Requested from NUVORA Android"))
    }

    suspend fun resetPassword(username: String, code: String, password: String): Account =
        api.resetPassword(RecoveryReset(username, code, password)).also { sessionStore.save(it) }

    suspend fun logout(token: String?) {
        try {
            if (token != null) api.logout("Bearer $token")
        } finally {
            sessionStore.clear()
        }
    }

    fun api(): MessagingApi = api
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
