package com.nuvora.app.data

import android.content.Context
import com.google.gson.Gson
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import retrofit2.HttpException

data class NativeGroupMember(
    val id: String,
    val username: String,
    val nickname: String,
    val photoUrl: String?,
    val online: Boolean?,
    val lastSeenAt: String?,
    val publicKey: String?,
    val encryptionFingerprint: String?,
    val verified: Boolean,
    val role: String? = null,
)

data class LocalMessage(
    val id: String,
    val conversationId: String,
    val senderId: String,
    val text: String,
    val createdAt: Long,
    val outgoing: Boolean,
    val status: String,
)

class NativeRepository(
    context: Context,
    private val account: StoredSession,
    private val api: MessagingApi,
) {
    private val authorization = "Bearer ${account.token}"
    private val dao = NuvoraDatabase.get(context).nativeDao()
    private val crypto = NativeCrypto(account.id)
    private val gson = Gson()

    suspend fun registerEncryptionKey() {
        api.registerPublicKey(authorization, PublicKeyRequest(crypto.publicKey()))
    }

    suspend fun trustContact(userId: String): NativeContactEntity {
        val contact = loadContact(userId)
        val publicKey = contact.publicKey
            ?: error("This account has not registered a native encryption key.")
        return contact.copy(trustedPublicKeyFingerprint = crypto.fingerprint(publicKey))
            .also { dao.saveContact(it) }
    }

    suspend fun profile(): UserProfile = api.me(authorization)

    suspend fun updateProfilePhoto(mediaType: String, base64: String): UserProfile {
        api.updatePhoto(authorization, PhotoUpload(mediaType, base64))
        return api.me(authorization)
    }

    suspend fun conversations(): List<Conversation> = api.conversations(authorization)

    suspend fun cachedContacts(): List<UserProfile> =
        dao.contacts(account.id).map { it.toProfile() }

    suspend fun cachedConversations(): List<Conversation> =
        dao.cachedConversationIds(account.id).mapNotNull { userId ->
            dao.contact(account.id, userId)?.let { contact ->
                Conversation(
                    id = contact.id,
                    username = contact.username,
                    nickname = contact.nickname,
                    photoUrl = contact.photoUrl,
                    online = contact.online,
                    lastSeenAt = contact.lastSeenAt,
                )
            }
        }

    suspend fun searchUser(username: String): UserProfile {
        val profile = api.findUser(authorization, username.trim())
        val publicKey = try {
            api.getPublicKey(authorization, profile.id).publicKey
        } catch (error: HttpException) {
            if (error.code() == 409) null else throw error
        }
        val existing = dao.contact(account.id, profile.id)
        if (existing?.publicKey != null && publicKey != null && existing.publicKey != publicKey) {
            error("This contact's encryption key changed. Verify their identity before messaging.")
        }
        val resolvedKey = publicKey ?: existing?.publicKey
        dao.saveContact(
            NativeContactEntity(
                accountId = account.id,
                id = profile.id,
                username = profile.username,
                nickname = profile.nickname,
                photoUrl = profile.photoUrl,
                publicKey = resolvedKey,
                trustedPublicKeyFingerprint = existing?.trustedPublicKeyFingerprint
                    ?.takeIf { resolvedKey != null && it == crypto.fingerprint(resolvedKey) },
                online = profile.online,
                lastSeenAt = profile.lastSeenAt,
            ),
        )
        return profile.copy(encryptionFingerprint = resolvedKey?.let(crypto::fingerprint))
    }

    suspend fun cachedContact(userId: String): NativeContactEntity? = dao.contact(account.id, userId)

    suspend fun loadContact(userId: String): NativeContactEntity {
        dao.contact(account.id, userId)?.let { cached ->
            try {
                val liveKey = api.getPublicKey(authorization, userId).publicKey
                if (cached.publicKey != null && cached.publicKey != liveKey) {
                    error("This contact's encryption key changed. Verify their identity before messaging.")
                }
                return cached.copy(publicKey = liveKey).also { dao.saveContact(it) }
            } catch (error: HttpException) {
                if (error.code() != 409) throw error
                return cached
            } catch (_: java.io.IOException) {
                return cached
            }
        }
        val profile = api.userById(authorization, userId)
        val publicKey = try {
            api.getPublicKey(authorization, userId).publicKey
        } catch (error: HttpException) {
            if (error.code() == 409) null else throw error
        }
        return NativeContactEntity(
            accountId = account.id,
            id = profile.id,
            username = profile.username,
            nickname = profile.nickname,
            photoUrl = profile.photoUrl,
            publicKey = publicKey,
            trustedPublicKeyFingerprint = null,
            online = profile.online,
            lastSeenAt = profile.lastSeenAt,
        ).also { dao.saveContact(it) }
    }

    fun observeMessages(conversationId: String): Flow<List<LocalMessage>> =
        dao.observeMessages(account.id, conversationId).map { messages ->
            messages.map { message ->
                LocalMessage(
                    id = message.id,
                    conversationId = message.conversationId,
                    senderId = message.senderId,
                    text = crypto.revealLocal(message.bodyCiphertext),
                    createdAt = message.createdAt,
                    outgoing = message.direction == "outgoing",
                    status = message.status,
                )
            }
        }

    suspend fun sendMessage(recipientId: String, text: String): String {
        val trimmed = text.trim()
        require(trimmed.isNotEmpty() && trimmed.length <= 2000) {
            "Messages must contain 1–2,000 characters."
        }
        val contact = loadContact(recipientId)
        val publicKey = contact.publicKey
            ?: api.getPublicKey(authorization, recipientId).publicKey.also { key ->
                dao.saveContact(contact.copy(publicKey = key))
            }
        require(contact.trustedPublicKeyFingerprint == crypto.fingerprint(publicKey)) {
            "Compare and verify this contact's safety code before sending."
        }
        val messageId = UUID.randomUUID().toString()
        val envelope = crypto.encryptFor(publicKey, messageId, recipientId, trimmed)
        val encryptedBody = crypto.protectLocal(trimmed)
        val message = NativeMessageEntity(
            id = messageId,
            accountId = account.id,
            conversationId = recipientId,
            senderId = account.id,
            bodyCiphertext = encryptedBody,
            createdAt = System.currentTimeMillis(),
            direction = "outgoing",
            status = "queued",
            envelopeJson = gson.toJson(envelope),
        )
        dao.saveMessage(message)
        return try {
            api.sendEncrypted(authorization, QueuedMessage(messageId, recipientId, envelope))
            dao.updateStatus(account.id, messageId, "sent")
            "Message sent securely. Delivery is pending."
        } catch (error: Exception) {
            if (error is HttpException && error.code() !in 500..599) throw error
            "Saved on this device. It will retry when the connection returns."
        }
    }

    suspend fun sendGroupMessage(
        groupId: String,
        text: String,
        members: List<NativeGroupMember>,
    ): String {
        val trimmed = text.trim()
        require(trimmed.isNotEmpty() && trimmed.length <= 2000) {
            "Messages must contain 1–2,000 characters."
        }
        val recipients = members.filterNot { it.id == account.id }
        require(recipients.isNotEmpty()) { "This group has no other active members." }
        val messageId = UUID.randomUUID().toString()
        val envelopes = recipients.map { member ->
            val publicKey = member.publicKey
                ?: error("@${member.username} has not registered a native encryption key.")
            require(member.verified) {
                "Compare and verify @${member.username}'s safety code before sending to this group."
            }
            GroupRecipientEnvelope(
                recipientId = member.id,
                envelope = crypto.encryptFor(publicKey, messageId, member.id, trimmed, groupId),
            )
        }
        val queued = GroupQueuedMessage(messageId, envelopes)
        dao.saveMessage(
            NativeMessageEntity(
                id = messageId,
                accountId = account.id,
                conversationId = groupId,
                senderId = account.id,
                bodyCiphertext = crypto.protectLocal(trimmed),
                createdAt = System.currentTimeMillis(),
                direction = "outgoing",
                status = "queued",
                envelopeJson = gson.toJson(queued),
                conversationType = "group",
            ),
        )
        return try {
            api.sendEncryptedGroupMessage(authorization, groupId, queued)
            dao.updateStatus(account.id, messageId, "sent")
            "Encrypted group message sent. Delivery is pending."
        } catch (error: Exception) {
            if (error is HttpException && error.code() !in 500..599) throw error
            "Saved on this device. It will retry when the connection returns."
        }
    }

    suspend fun syncInbox() {
        for (pending in api.inbox(authorization)) {
            val sender = try {
                loadContact(pending.senderId)
            } catch (error: HttpException) {
                if (error.code() != 404) throw error
                dao.saveContact(
                    NativeContactEntity(
                        accountId = account.id,
                        id = pending.senderId,
                        username = pending.senderId,
                        nickname = "NUVORA user",
                        photoUrl = null,
                        publicKey = null,
                        trustedPublicKeyFingerprint = null,
                        online = null,
                        lastSeenAt = null,
                    ),
                )
                throw IllegalStateException(
                    "The sender account is no longer available; this encrypted message was not acknowledged.",
                )
            }
            val senderKey = sender.publicKey ?: error("The sender has no verified native key.")
            if (sender.trustedPublicKeyFingerprint != crypto.fingerprint(senderKey)) {
                throw SecurityException(
                    "An encrypted message is waiting. Compare and verify the sender's safety code in their conversation first.",
                )
            }
            val conversationId = pending.conversationId ?: pending.senderId
            val body = crypto.decrypt(
                pending.envelope,
                pending.id,
                account.id,
                senderKey,
                contextId = pending.conversationId,
            )
            dao.saveMessage(
                NativeMessageEntity(
                    id = pending.id,
                    accountId = account.id,
                    conversationId = conversationId,
                    senderId = pending.senderId,
                    bodyCiphertext = crypto.protectLocal(body),
                    createdAt = parseTimestamp(pending.createdAt),
                    direction = "incoming",
                    status = "delivered",
                    envelopeJson = null,
                    conversationType = pending.conversationType,
                ),
            )
            api.markDelivered(authorization, pending.id)
        }
    }

    suspend fun markConversationRead(conversationId: String) {
        val unread = dao.unreadMessages(account.id, conversationId)
        for (message in unread) {
            api.markRead(authorization, message.id)
            dao.updateStatus(account.id, message.id, "read")
        }
    }

    suspend fun syncReceipts() {
        val receipts = api.receipts(authorization)
        for (receipt in receipts) {
            val status = if (receipt.status == "read") "read" else "delivered"
            dao.updateStatus(account.id, receipt.messageId, status)
        }
        if (receipts.isNotEmpty()) {
            api.acknowledgeReceipts(authorization, MessageIds(receipts.map { it.messageId }.distinct()))
        }
    }

    suspend fun retryOutbox() {
        for (message in dao.queuedMessages(account.id)) {
            if (message.conversationType == "group" || message.conversationType == "channel") {
                val queued = try {
                    gson.fromJson(message.envelopeJson, GroupQueuedMessage::class.java)
                } catch (_: Exception) {
                    error("A queued group message could not be read from the local cache.")
                }
                val members = if (message.conversationType == "channel") {
                    channelMembers(message.conversationId)
                } else {
                    groupMembers(message.conversationId)
                }
                val currentRecipients = members.filterNot { it.id == account.id }
                if (currentRecipients.size != queued.envelopes.size ||
                    currentRecipients.any { member ->
                        !member.verified || queued.envelopes.none { it.recipientId == member.id }
                    }) {
                    continue
                }
                try {
                    if (message.conversationType == "channel") {
                        api.sendEncryptedChannelMessage(authorization, message.conversationId, queued)
                    } else {
                        api.sendEncryptedGroupMessage(authorization, message.conversationId, queued)
                    }
                    dao.updateStatus(account.id, message.id, "sent")
                } catch (error: HttpException) {
                    if (error.code() !in 500..599 && error.code() != 409) throw error
                } catch (_: java.io.IOException) {
                    return
                }
                continue
            }
            val recipient = try {
                loadContact(message.conversationId)
            } catch (error: IllegalStateException) {
                continue
            }
            val publicKey = recipient.publicKey ?: continue
            if (recipient.trustedPublicKeyFingerprint != crypto.fingerprint(publicKey)) continue
            val envelopeJson = message.envelopeJson ?: continue
            try {
                api.sendEncrypted(
                    authorization,
                    QueuedMessage(
                        messageId = message.id,
                        recipientId = recipient.id,
                        envelope = gson.fromJson(envelopeJson, NativeEnvelope::class.java),
                    ),
                )
                dao.updateStatus(account.id, message.id, "sent")
            } catch (error: HttpException) {
                if (error.code() !in 500..599 && error.code() != 409) throw error
            } catch (_: java.io.IOException) {
                return
            }
        }
    }

    suspend fun heartbeat() {
        api.heartbeat(authorization)
    }

    suspend fun privacySettings(): PrivacySettings = api.privacySettings(authorization)

    suspend fun updatePrivacy(showLastSeen: Boolean): PrivacySettings =
        api.updatePrivacySettings(authorization, PrivacySettingsUpdate(showLastSeen))

    suspend fun groups(): List<GroupChat> = api.groups(authorization)

    suspend fun channels(): List<ChannelChat> = api.channels(authorization)

    suspend fun searchChannels(query: String): List<ChannelSearchResponse> =
        api.searchChannels(authorization, query)

    suspend fun createChannel(
        name: String,
        description: String,
        isPublic: Boolean,
        memberIds: List<String>,
    ): ChannelChat = api.createChannel(
        authorization,
        ChannelCreateRequest(name, description, isPublic, memberIds),
    )

    suspend fun subscribeChannel(channelId: String): ChannelChat =
        api.subscribeChannel(authorization, channelId)

    suspend fun inviteToChannel(channelId: String, userIds: List<String>) {
        api.inviteToChannel(authorization, channelId, ChannelInvitations(userIds))
    }

    suspend fun channelMembers(channelId: String): List<NativeGroupMember> =
        api.channelMembers(authorization, channelId).map { profile ->
            val contact = loadContact(profile.id)
            val fingerprint = contact.publicKey?.let(crypto::fingerprint)
            NativeGroupMember(
                id = profile.id,
                username = profile.username,
                nickname = profile.nickname,
                photoUrl = profile.photoUrl,
                online = profile.online,
                lastSeenAt = profile.lastSeenAt,
                publicKey = contact.publicKey,
                encryptionFingerprint = fingerprint,
                verified = profile.id == account.id ||
                    (fingerprint != null && contact.trustedPublicKeyFingerprint == fingerprint),
                role = profile.role,
            )
        }

    suspend fun sendChannelMessage(
        channelId: String,
        text: String,
        members: List<NativeGroupMember>,
        canPublish: Boolean,
    ): String {
        require(canPublish) { "Only channel owners and administrators can publish." }
        val trimmed = text.trim()
        require(trimmed.isNotEmpty() && trimmed.length <= 2000) {
            "Posts must contain 1–2,000 characters."
        }
        require(members.any { it.id == account.id && it.verified }) {
            "Your device's native key is not ready for channel posting."
        }
        return sendBroadcast(channelId, trimmed, members, "channel")
    }

    private suspend fun sendBroadcast(
        conversationId: String,
        trimmed: String,
        members: List<NativeGroupMember>,
        type: String,
    ): String {
        val recipients = members.filterNot { it.id == account.id }
        require(recipients.isNotEmpty()) { "This conversation has no other members." }
        val messageId = UUID.randomUUID().toString()
        val envelopes = recipients.map { member ->
            val publicKey = member.publicKey
                ?: error("@${member.username} has not registered a native encryption key.")
            require(member.verified) {
                "Compare and verify @${member.username}'s safety code before publishing."
            }
            GroupRecipientEnvelope(
                recipientId = member.id,
                envelope = crypto.encryptFor(publicKey, messageId, member.id, trimmed, conversationId),
            )
        }
        val queued = GroupQueuedMessage(messageId, envelopes)
        dao.saveMessage(
            NativeMessageEntity(
                id = messageId,
                accountId = account.id,
                conversationId = conversationId,
                senderId = account.id,
                bodyCiphertext = crypto.protectLocal(trimmed),
                createdAt = System.currentTimeMillis(),
                direction = "outgoing",
                status = "queued",
                envelopeJson = gson.toJson(queued),
                conversationType = type,
            ),
        )
        return try {
            if (type == "channel") {
                api.sendEncryptedChannelMessage(authorization, conversationId, queued)
            } else {
                api.sendEncryptedGroupMessage(authorization, conversationId, queued)
            }
            dao.updateStatus(account.id, messageId, "sent")
            if (type == "channel") "Encrypted channel post sent. Delivery is pending."
            else "Encrypted group message sent. Delivery is pending."
        } catch (error: Exception) {
            if (error is HttpException && error.code() !in 500..599) throw error
            "Saved on this device. It will retry when the connection returns."
        }
    }

    suspend fun groupMembers(groupId: String): List<NativeGroupMember> =
        api.groupMembers(authorization, groupId).map { profile ->
            val contact = loadContact(profile.id)
            val fingerprint = contact.publicKey?.let(crypto::fingerprint)
            NativeGroupMember(
                id = profile.id,
                username = profile.username,
                nickname = profile.nickname,
                photoUrl = profile.photoUrl,
                online = profile.online,
                lastSeenAt = profile.lastSeenAt,
                publicKey = contact.publicKey,
                encryptionFingerprint = fingerprint,
                verified = profile.id == account.id ||
                    (fingerprint != null && contact.trustedPublicKeyFingerprint == fingerprint),
            )
        }

    suspend fun searchGroups(query: String): List<GroupSearchResponse> =
        api.searchGroups(authorization, query)

    suspend fun joinGroup(id: String): GroupChat = api.joinGroup(authorization, id)

    suspend fun createGroup(
        name: String,
        photoType: String,
        photoBase64: String,
        memberIds: List<String>,
    ): GroupChat = api.createGroup(
        authorization,
        GroupCreateRequest(name, photoType, photoBase64, memberIds),
    )

    suspend fun notifications(): List<NotificationItem> = api.notifications(authorization)

    suspend fun logout() = api.logout(authorization)

    suspend fun requestRecovery(username: String, email: String) {
        api.requestRecovery(RecoveryRequest(username, email, "Requested from NUVORA Android"))
    }

    suspend fun resetPassword(username: String, code: String, newPassword: String): Account =
        api.resetPassword(RecoveryReset(username, code, newPassword))

    private fun parseTimestamp(value: String): Long = try {
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US)
            .apply { timeZone = TimeZone.getTimeZone("UTC") }
            .parse(value)?.time ?: System.currentTimeMillis()
    } catch (_: Exception) {
        System.currentTimeMillis()
    }

    private fun NativeContactEntity.toProfile() = UserProfile(
        id = id,
        username = username,
        nickname = nickname,
        photoUrl = photoUrl,
        encryptionFingerprint = publicKey?.let(crypto::fingerprint),
        online = online,
        lastSeenAt = lastSeenAt,
    )
}
