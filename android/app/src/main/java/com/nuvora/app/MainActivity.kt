package com.nuvora.app

import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.nuvora.app.data.Account
import com.nuvora.app.data.ApiClient
import com.nuvora.app.data.AuthRepository
import com.nuvora.app.data.ChannelChat
import com.nuvora.app.data.ChannelSearchResponse
import com.nuvora.app.data.Conversation
import com.nuvora.app.data.DeliveryReceipt
import com.nuvora.app.data.GroupChat
import com.nuvora.app.data.GroupSearchResponse
import com.nuvora.app.data.LocalMessage
import com.nuvora.app.data.NativeRepository
import com.nuvora.app.data.NativeGroupMember
import com.nuvora.app.data.NotificationItem
import com.nuvora.app.data.SessionStore
import com.nuvora.app.data.StoredSession
import com.nuvora.app.data.UserProfile
import com.nuvora.app.workers.NativeSyncWorker
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import retrofit2.HttpException
import java.util.concurrent.TimeUnit

private val Midnight = Color(0xFF080D23)
private val ElectricBlue = Color(0xFF2563EB)
private val ElectricViolet = Color(0xFF7547F5)
private val IceWhite = Color(0xFFEAF0FF)
private val SecondaryText = Color(0xFFA6B5D8)
private val Panel = Color(0xFF111A35)
private val PanelLight = Color(0xFF19264C)
private val OnlineGreen = Color(0xFF42D6A4)
private val ErrorRed = Color(0xFFFF858C)

class MainActivity : ComponentActivity() {
    private val accountViewModel: AccountViewModel by viewModels {
        AccountViewModel.Factory(applicationContext)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = android.graphics.Color.rgb(8, 13, 35)
        window.navigationBarColor = android.graphics.Color.rgb(8, 13, 35)
        setContent {
            MaterialTheme {
                Surface(Modifier.fillMaxSize(), color = Midnight) {
                    NuvoraApp(accountViewModel)
                }
            }
        }
    }
}

data class AppState(
    val loading: Boolean = true,
    val busy: Boolean = false,
    val session: StoredSession? = null,
    val profile: UserProfile? = null,
    val conversations: List<Conversation> = emptyList(),
    val contacts: List<UserProfile> = emptyList(),
    val messages: List<LocalMessage> = emptyList(),
    val groups: List<GroupChat> = emptyList(),
    val channels: List<ChannelChat> = emptyList(),
    val discoveredChannels: List<ChannelSearchResponse> = emptyList(),
    val activeGroup: GroupChat? = null,
    val activeChannel: ChannelChat? = null,
    val groupParticipants: List<NativeGroupMember> = emptyList(),
    val discoveredGroups: List<GroupSearchResponse> = emptyList(),
    val notifications: List<NotificationItem> = emptyList(),
    val contact: UserProfile? = null,
    val contactKeyVerified: Boolean = false,
    val privacyVisible: Boolean = true,
    val encryptionReady: Boolean = false,
    val connection: String = "Connecting",
    val error: String? = null,
    val notice: String? = null,
    val groupPhotoBase64: String? = null,
    val groupPhotoType: String? = null,
    val selectedMembers: List<UserProfile> = emptyList(),
)

class AccountViewModel(private val context: Context) : ViewModel() {
    private val auth = ApiClient.create(SessionStore(context))
    private val mutableState = MutableStateFlow(AppState())
    val state: StateFlow<AppState> = mutableState.asStateFlow()
    private var repository: NativeRepository? = null
    private var syncJob: Job? = null
    private var messageObserver: Job? = null
    private var activeConversation: String? = null

    init {
        viewModelScope.launch {
            try {
                val saved = auth.restoreSession()
                if (saved == null) {
                    mutableState.value = AppState(loading = false, connection = "Signed out")
                } else {
                    activateSession(saved, showLoading = true)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                mutableState.value = AppState(
                    loading = false,
                    connection = "Signed out",
                    error = error.message ?: "Could not restore the saved session.",
                )
            }
        }
    }

    fun signIn(username: String, password: String) = authenticate {
        auth.login(username.trim(), password)
    }

    fun register(username: String, nickname: String, password: String, accepted: Boolean) = authenticate {
        require(accepted) { "Accept the Terms, Privacy Policy, and Community Guidelines to continue." }
        auth.register(username.trim(), nickname.trim(), password, accepted)
    }

    fun requestRecovery(username: String, email: String) = perform {
        auth.requestRecovery(username.trim(), email.trim())
        mutableState.value = mutableState.value.copy(
            notice = "If the account exists, your recovery request has been sent for review.",
        )
    }

    fun resetPassword(username: String, code: String, password: String) = authenticate {
        auth.resetPassword(username.trim(), code.trim(), password)
    }

    fun refresh() = perform {
        val repo = requireRepository()
        val conversations = repo.conversations()
        val profile = repo.profile()
        val groups = repo.groups()
        mutableState.value = mutableState.value.copy(
            conversations = conversations,
            profile = profile,
            groups = groups,
            connection = "Connected",
            error = null,
        )
    }

    fun loadContact(username: String) = perform {
        val contact = requireRepository().searchUser(username)
        val existing = mutableState.value.contacts.filterNot { it.id == contact.id }
        mutableState.value = mutableState.value.copy(
            contact = contact,
            contacts = existing + contact,
            notice = null,
        )
    }

    fun openConversation(userId: String, nickname: String? = null) = perform {
        val repo = requireRepository()
        val loaded = repo.loadContact(userId)
        val contact = UserProfile(
            id = loaded.id,
            username = loaded.username,
            nickname = nickname ?: loaded.nickname,
            photoUrl = loaded.photoUrl,
            online = loaded.online,
            lastSeenAt = loaded.lastSeenAt,
            encryptionFingerprint = loaded.publicKey?.let {
                com.nuvora.app.data.NativeCrypto(state.value.session?.id ?: "").fingerprint(it)
            },
        )
        mutableState.value = mutableState.value.copy(
            contact = contact,
            contactKeyVerified = loaded.publicKey != null &&
                loaded.trustedPublicKeyFingerprint == contact.encryptionFingerprint,
            error = null,
        )
        activeConversation = userId
        messageObserver?.cancel()
        messageObserver = viewModelScope.launch {
            repo.observeMessages(userId).collect { messages ->
                mutableState.value = mutableState.value.copy(messages = messages)
            }
        }
        repo.markConversationRead(userId)
    }

    fun openGroup(groupId: String) = perform {
        val repo = requireRepository()
        val group = repo.groups().firstOrNull { it.id == groupId }
            ?: error("You are no longer a member of this group.")
        val members = repo.groupMembers(groupId)
        mutableState.value = mutableState.value.copy(
            activeGroup = group,
            groupParticipants = members,
            contact = null,
            contactKeyVerified = false,
            messages = emptyList(),
            error = null,
        )
        activeConversation = groupId
        messageObserver?.cancel()
        messageObserver = viewModelScope.launch {
            repo.observeMessages(groupId).collect { messages ->
                mutableState.value = mutableState.value.copy(messages = messages)
            }
        }
        repo.markConversationRead(groupId)
    }

    fun openChannel(channelId: String) = perform {
        val repo = requireRepository()
        val channel = repo.channels().firstOrNull { it.id == channelId }
            ?: error("You are no longer subscribed to this channel.")
        val members = repo.channelMembers(channelId)
        mutableState.value = mutableState.value.copy(
            activeGroup = GroupChat(
                id = channel.id,
                name = channel.name,
                ownerId = channel.ownerId,
                memberCount = channel.subscriberCount,
            ),
            activeChannel = channel,
            groupParticipants = members,
            contact = null,
            contactKeyVerified = false,
            messages = emptyList(),
            error = null,
        )
        activeConversation = channelId
        messageObserver?.cancel()
        messageObserver = viewModelScope.launch {
            repo.observeMessages(channelId).collect { messages ->
                mutableState.value = mutableState.value.copy(messages = messages)
            }
        }
        repo.markConversationRead(channelId)
    }

    fun closeConversation() {
        activeConversation = null
        messageObserver?.cancel()
        mutableState.value = mutableState.value.copy(
            contact = null,
            contactKeyVerified = false,
            activeGroup = null,
            activeChannel = null,
            groupParticipants = emptyList(),
            messages = emptyList(),
        )
    }

    fun sendMessage(userId: String, text: String) = perform {
        val notice = requireRepository().sendMessage(userId, text)
        mutableState.value = mutableState.value.copy(notice = notice, error = null)
        syncOnce()
    }

    fun sendGroupMessage(groupId: String, text: String) = perform {
        val notice = requireRepository().sendGroupMessage(
            groupId,
            text,
            mutableState.value.groupParticipants,
        )
        mutableState.value = mutableState.value.copy(notice = notice, error = null)
        syncOnce()
    }

    fun sendChannelMessage(channelId: String, text: String) = perform {
        val current = mutableState.value
        val channel = current.activeChannel
            ?: error("Open a subscribed channel before publishing.")
        val notice = requireRepository().sendChannelMessage(
            channelId,
            text,
            current.groupParticipants,
            channel.role == "owner" || channel.role == "admin",
        )
        mutableState.value = mutableState.value.copy(notice = notice, error = null)
        syncOnce()
    }

    fun loadChannels() = perform {
        mutableState.value = mutableState.value.copy(channels = requireRepository().channels())
    }

    fun searchChannels(query: String) = perform {
        if (query.trim().length < 2) {
            mutableState.value = mutableState.value.copy(discoveredChannels = emptyList())
        } else {
            mutableState.value = mutableState.value.copy(
                discoveredChannels = requireRepository().searchChannels(query.trim()),
            )
        }
    }

    fun subscribeChannel(channelId: String) = perform {
        requireRepository().subscribeChannel(channelId)
        mutableState.value = mutableState.value.copy(
            channels = requireRepository().channels(),
            discoveredChannels = mutableState.value.discoveredChannels.map { channel ->
                if (channel.id == channelId) channel.copy(isSubscribed = true) else channel
            },
            notice = "Channel subscription added.",
        )
    }

    fun startChannelCreation() {
        mutableState.value = mutableState.value.copy(selectedMembers = emptyList(), notice = null, error = null)
    }

    fun createChannel(name: String, description: String, isPublic: Boolean) = perform {
        val selected = mutableState.value.selectedMembers.map { it.id }.distinct()
        require(isPublic || selected.isNotEmpty()) {
            "Choose at least one member when creating a private channel."
        }
        val channel = requireRepository().createChannel(name, description, isPublic, selected)
        mutableState.value = mutableState.value.copy(
            channels = requireRepository().channels(),
            selectedMembers = emptyList(),
            notice = "Channel created.",
            error = null,
        )
    }

    fun trustGroupMember(userId: String) = perform {
        val trusted = requireRepository().trustContact(userId)
        val fingerprint = trusted.publicKey?.let {
            com.nuvora.app.data.NativeCrypto(state.value.session?.id ?: "").fingerprint(it)
        }
        mutableState.value = mutableState.value.copy(
            groupParticipants = mutableState.value.groupParticipants.map { member ->
                if (member.id == userId) {
                    member.copy(
                        publicKey = trusted.publicKey,
                        encryptionFingerprint = fingerprint,
                        verified = fingerprint != null &&
                            trusted.trustedPublicKeyFingerprint == fingerprint,
                    )
                } else {
                    member
                }
            },
            notice = "Group member safety code pinned on this device.",
            error = null,
        )
        syncOnce()
    }

    fun trustContact(userId: String) = perform {
        val trusted = requireRepository().trustContact(userId)
        val fingerprint = trusted.publicKey?.let {
            com.nuvora.app.data.NativeCrypto(state.value.session?.id ?: "").fingerprint(it)
        }
        val currentContact = mutableState.value.contact
        mutableState.value = mutableState.value.copy(
            contact = currentContact?.copy(encryptionFingerprint = fingerprint),
            contactKeyVerified = fingerprint != null &&
                trusted.trustedPublicKeyFingerprint == fingerprint,
            notice = "Safety code verified and pinned on this device.",
            error = null,
        )
        syncOnce()
    }

    fun loadGroups() = perform {
        mutableState.value = mutableState.value.copy(groups = requireRepository().groups())
    }

    fun searchGroups(query: String) = perform {
        if (query.trim().length < 2) {
            mutableState.value = mutableState.value.copy(discoveredGroups = emptyList())
        } else {
            mutableState.value = mutableState.value.copy(
                discoveredGroups = requireRepository().searchGroups(query.trim()),
            )
        }
    }

    fun joinGroup(groupId: String) = perform {
        requireRepository().joinGroup(groupId)
        mutableState.value = mutableState.value.copy(
            groups = requireRepository().groups(),
            notice = "You joined the group.",
        )
    }

    fun setGroupPhoto(base64: String?, mediaType: String?) {
        mutableState.value = mutableState.value.copy(groupPhotoBase64 = base64, groupPhotoType = mediaType)
    }

    fun reportError(error: Throwable) {
        mutableState.value = mutableState.value.copy(error = readableError(error))
    }

    fun addGroupMember(username: String) = perform {
        val user = requireRepository().searchUser(username)
        require(user.encryptionFingerprint != null) {
            "@${user.username} must sign in to NUVORA Android and register an encryption key before joining this encrypted conversation."
        }
        val existing = mutableState.value.selectedMembers
        if (existing.none { it.id == user.id }) {
            mutableState.value = mutableState.value.copy(selectedMembers = existing + user)
        }
    }

    fun removeGroupMember(userId: String) {
        mutableState.value = mutableState.value.copy(
            selectedMembers = mutableState.value.selectedMembers.filterNot { it.id == userId },
        )
    }

    fun createGroup(name: String) = perform {
        val current = mutableState.value
        val photo = current.groupPhotoBase64 ?: error("Choose a group photo before creating the group.")
        val photoType = current.groupPhotoType ?: error("The selected group image type is not supported.")
        require(current.selectedMembers.isNotEmpty()) { "Add at least one other member." }
        requireRepository().createGroup(
            name = name.trim(),
            photoType = photoType,
            photoBase64 = photo,
            memberIds = current.selectedMembers.map { it.id },
        )
        mutableState.value = current.copy(
            groups = requireRepository().groups(),
            groupPhotoBase64 = null,
            groupPhotoType = null,
            selectedMembers = emptyList(),
            notice = "Group created.",
        )
    }

    fun loadNotifications() = perform {
        mutableState.value = mutableState.value.copy(notifications = requireRepository().notifications())
    }

    fun loadPrivacy() = perform {
        mutableState.value = mutableState.value.copy(
            privacyVisible = requireRepository().privacySettings().showLastSeen,
        )
    }

    fun uploadProfilePhoto(mediaType: String, base64: String) = perform {
        val profile = requireRepository().updateProfilePhoto(mediaType, base64)
        mutableState.value = mutableState.value.copy(profile = profile, notice = "Profile photo updated.")
    }

    fun setPrivacy(value: Boolean) = perform {
        val saved = requireRepository().updatePrivacy(value)
        mutableState.value = mutableState.value.copy(
            privacyVisible = saved.showLastSeen,
            notice = if (value) "Last-seen visibility is enabled." else "Last-seen and online status are hidden.",
        )
    }

    fun clearNotice() {
        mutableState.value = mutableState.value.copy(notice = null)
    }

    fun showError(message: String) {
        mutableState.value = mutableState.value.copy(error = message)
    }

    fun logout() = viewModelScope.launch {
        val token = mutableState.value.session?.token
        syncJob?.cancel()
        messageObserver?.cancel()
        WorkManager.getInstance(context).cancelUniqueWork("nuvora-background-sync")
        val result = runCatching { auth.logout(token) }
        repository = null
        activeConversation = null
        mutableState.value = AppState(
            loading = false,
            connection = "Signed out",
            error = result.exceptionOrNull()?.let {
                "Signed out on this device; the server could not be reached to revoke the session."
            },
        )
    }

    private fun authenticate(request: suspend () -> Account) = viewModelScope.launch {
        mutableState.value = mutableState.value.copy(busy = true, error = null, notice = null)
        try {
            val account = request()
            val session = auth.restoreSession()
                ?: error("The server signed in, but the local session could not be saved.")
            if (session.id != account.id) error("The saved account did not match the server response.")
            activateSession(session, showLoading = false)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            mutableState.value = mutableState.value.copy(
                loading = false,
                busy = false,
                error = readableError(error),
            )
        }
    }

    private suspend fun activateSession(session: StoredSession, showLoading: Boolean) {
        val api = auth.api()
        val native = NativeRepository(context, session, api)
        repository = native
        val localConversations = native.cachedConversations()
        val localContacts = native.cachedContacts()
        mutableState.value = mutableState.value.copy(
            loading = showLoading,
            busy = false,
            session = session,
            conversations = localConversations,
            contacts = localContacts,
            connection = "Connecting",
            error = null,
        )
        var keyReady = false
        var setupError: String? = null
        try {
            native.registerEncryptionKey()
            keyReady = true
        } catch (error: Exception) {
            setupError = readableError(error)
        }
        try {
            val profile = native.profile()
            val privacyVisible = try {
                native.privacySettings().showLastSeen
            } catch (error: Exception) {
                setupError = setupError ?: readableError(error)
                mutableState.value = mutableState.value.copy(error = setupError)
                mutableState.value.privacyVisible
            }
            mutableState.value = mutableState.value.copy(
                loading = false,
                profile = profile,
                encryptionReady = keyReady,
                privacyVisible = privacyVisible,
                connection = "Connected",
                error = setupError,
            )
            scheduleBackgroundSync()
            syncOnce()
            startSyncLoop()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            mutableState.value = mutableState.value.copy(
                loading = false,
                encryptionReady = keyReady,
                connection = "Offline",
                error = setupError ?: readableError(error),
            )
            scheduleBackgroundSync()
            startSyncLoop()
        }
    }

    private fun startSyncLoop() {
        syncJob?.cancel()
        syncJob = viewModelScope.launch {
            var lastPresence = 0L
            var lastConversations = 0L
            while (mutableState.value.session != null) {
                val now = System.currentTimeMillis()
                try {
                    val repo = requireRepository()
                    if (!mutableState.value.encryptionReady) {
                        repo.registerEncryptionKey()
                        mutableState.value = mutableState.value.copy(encryptionReady = true)
                    }
                    if (now - lastPresence >= 25_000L) {
                        repo.heartbeat()
                        lastPresence = now
                    }
                    repo.syncInbox()
                    repo.syncReceipts()
                    repo.retryOutbox()
                    if (now - lastConversations >= 30_000L) {
                        val conversations = repo.conversations()
                        mutableState.value = mutableState.value.copy(
                            conversations = conversations,
                            connection = "Connected",
                            error = null,
                        )
                        lastConversations = now
                    } else {
                        mutableState.value = mutableState.value.copy(connection = "Connected")
                    }
                    activeConversation?.let { repo.markConversationRead(it) }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    if (error is HttpException && error.code() in listOf(401, 403)) {
                        expireSession()
                        return@launch
                    }
                    mutableState.value = mutableState.value.copy(
                        connection = if (error is SecurityException) "Connected" else "Offline",
                        error = readableError(error),
                    )
                }
                delay(4_000L)
            }
        }
    }

    private suspend fun syncOnce() {
        val repo = repository ?: return
        try {
            repo.heartbeat()
            repo.syncInbox()
            repo.syncReceipts()
            repo.retryOutbox()
            mutableState.value = mutableState.value.copy(connection = "Connected")
        } catch (error: Exception) {
            if (error is HttpException && error.code() in listOf(401, 403)) {
                expireSession()
                return
            }
            mutableState.value = mutableState.value.copy(
                connection = if (error is SecurityException) "Connected" else "Offline",
                error = readableError(error),
            )
        }
    }

    private fun scheduleBackgroundSync() {
        val request = PeriodicWorkRequestBuilder<NativeSyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build(),
            )
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            "nuvora-background-sync",
            ExistingPeriodicWorkPolicy.KEEP,
            request,
        )
    }

    private suspend fun expireSession() {
        runCatching { auth.logout(mutableState.value.session?.token) }
        syncJob?.cancel()
        WorkManager.getInstance(context).cancelUniqueWork("nuvora-background-sync")
        repository = null
        mutableState.value = AppState(
            loading = false,
            connection = "Signed out",
            error = "Your session expired. Sign in again.",
        )
    }

    private fun perform(action: suspend () -> Unit) = viewModelScope.launch {
        mutableState.value = mutableState.value.copy(busy = true, error = null)
        try {
            action()
            mutableState.value = mutableState.value.copy(busy = false)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            mutableState.value = mutableState.value.copy(busy = false, error = readableError(error))
        }
    }

    private fun requireRepository(): NativeRepository =
        repository ?: error("Sign in to use NUVORA messaging.")

    private fun readableError(error: Throwable): String =
        if (error is HttpException) {
            when (error.code()) {
                400, 401, 403, 404, 409, 429 -> serverError(error)
                else -> "NUVORA server returned ${error.code()}. Try again shortly."
            }
        } else {
            error.message ?: "Could not complete the request."
        }

    private fun serverError(error: HttpException): String {
        val message = runCatching { error.response()?.errorBody()?.string() }.getOrNull()
        val parsed = runCatching {
            Regex("\"error\"\\s*:\\s*\"([^\"]+)\"").find(message.orEmpty())?.groupValues?.get(1)
        }.getOrNull()
        return parsed ?: "NUVORA server rejected the request (${error.code()})."
    }

    class Factory(private val context: Context) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            require(modelClass.isAssignableFrom(AccountViewModel::class.java))
            return AccountViewModel(context) as T
        }
    }
}

@Composable
private fun NuvoraApp(viewModel: AccountViewModel) {
    val state by viewModel.state.collectAsState()
    val nav = rememberNavController()
    LaunchedEffect(state.session?.token) {
        val route = nav.currentDestination?.route
        if (state.session != null && route in setOf("welcome", "login", "register", "recovery")) {
            nav.navigate("home") { popUpTo(nav.graph.id) { inclusive = true } }
        } else if (state.session == null && route != null && route !in setOf("welcome", "login", "register", "recovery")) {
            nav.navigate("welcome") { popUpTo(nav.graph.id) { inclusive = true } }
        }
    }
    if (state.loading) {
        SplashScreen(state.connection)
        return
    }
    NavHost(navController = nav, startDestination = if (state.session == null) "welcome" else "home") {
        composable("welcome") {
            WelcomeScreen(
                onGetStarted = { nav.navigate("register") },
                onSignIn = { nav.navigate("login") },
            )
        }
        composable("login") {
            LoginScreen(
                state,
                onLogin = viewModel::signIn,
                onRegister = { nav.navigate("register") },
                onRecovery = { nav.navigate("recovery") },
            )
        }
        composable("register") {
            RegisterScreen(
                state,
                onRegister = viewModel::register,
                onLogin = { nav.navigate("login") },
            )
        }
        composable("recovery") {
            RecoveryScreen(
                state = state,
                onRequest = viewModel::requestRecovery,
                onReset = viewModel::resetPassword,
                onBack = { nav.popBackStack() },
                onSignedIn = { nav.navigate("home") { popUpTo("welcome") { inclusive = true } } },
            )
        }
        composable("home") {
            HomeHub(
                state = state,
                viewModel = viewModel,
                onOpenChat = { id, nickname ->
                    nav.navigate("chat/$id")
                },
                onOpenGroup = { id -> nav.navigate("group/$id") },
                onOpenChannel = { id -> nav.navigate("channel/$id") },
                onCreateGroup = { nav.navigate("create-group") },
                onCreateChannel = { nav.navigate("create-channel") },
                onProfile = { nav.navigate("profile") },
                onNotifications = { viewModel.loadNotifications(); nav.navigate("notifications") },
            )
        }
        composable(
            "chat/{userId}",
            arguments = listOf(navArgument("userId") { type = NavType.StringType }),
        ) { entry ->
            val userId = entry.arguments?.getString("userId").orEmpty()
            LaunchedEffect(userId) { viewModel.openConversation(userId) }
            ConversationScreen(
                state = state,
                onBack = {
                    viewModel.closeConversation()
                    nav.popBackStack()
                },
                onSend = { text -> viewModel.sendMessage(userId, text) },
                onTrust = { viewModel.trustContact(userId) },
                onRefresh = viewModel::refresh,
            )
        }
        composable(
            "group/{groupId}",
            arguments = listOf(navArgument("groupId") { type = NavType.StringType }),
        ) { entry ->
            val groupId = entry.arguments?.getString("groupId").orEmpty()
            LaunchedEffect(groupId) { viewModel.openGroup(groupId) }
            GroupConversationScreen(
                state = state,
                onBack = {
                    viewModel.closeConversation()
                    nav.popBackStack()
                },
                onSend = { text -> viewModel.sendGroupMessage(groupId, text) },
                onTrustMember = viewModel::trustGroupMember,
            )
        }
        composable(
            "channel/{channelId}",
            arguments = listOf(navArgument("channelId") { type = NavType.StringType }),
        ) { entry ->
            val channelId = entry.arguments?.getString("channelId").orEmpty()
            LaunchedEffect(channelId) { viewModel.openChannel(channelId) }
            GroupConversationScreen(
                state = state,
                onBack = {
                    viewModel.closeConversation()
                    nav.popBackStack()
                },
                onSend = { text -> viewModel.sendChannelMessage(channelId, text) },
                onTrustMember = viewModel::trustGroupMember,
            )
        }
        composable("create-group") {
            LaunchedEffect(state.notice) {
                if (state.notice == "Group created.") {
                    viewModel.clearNotice()
                    nav.popBackStack()
                }
            }
            CreateGroupScreen(
                state = state,
                onPhoto = viewModel::setGroupPhoto,
                onPhotoError = viewModel::reportError,
                onAddMember = viewModel::addGroupMember,
                onRemoveMember = viewModel::removeGroupMember,
                onCreate = viewModel::createGroup,
                onBack = { nav.popBackStack() },
            )
        }
        composable("create-channel") {
            LaunchedEffect(state.notice) {
                if (state.notice == "Channel created.") {
                    viewModel.clearNotice()
                    nav.popBackStack()
                }
            }
            CreateChannelScreen(
                state = state,
                onAddMember = viewModel::addGroupMember,
                onRemoveMember = viewModel::removeGroupMember,
                onCreate = viewModel::createChannel,
                onBack = { nav.popBackStack() },
            )
        }
        composable("profile") {
            ProfileScreen(
                state = state,
                onBack = { nav.popBackStack() },
                onSettings = { nav.navigate("settings") },
                onPhoto = viewModel::uploadProfilePhoto,
                onPhotoError = viewModel::reportError,
            )
        }
        composable("settings") {
            SettingsScreen(
                state = state,
                onBack = { nav.popBackStack() },
                onPrivacy = viewModel::setPrivacy,
                onLogout = viewModel::logout,
            )
        }
        composable("notifications") {
            NotificationsScreen(state, onBack = { nav.popBackStack() }, onRefresh = viewModel::loadNotifications)
        }
    }
}

@Composable
private fun SplashScreen(status: String) {
    PageBackground {
        Column(
            Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            BrandMark(large = true)
            Spacer(Modifier.height(18.dp))
            Text("Beyond messages.", color = IceWhite, fontSize = 18.sp)
            Text("Beyond distance.", color = ElectricBlue, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(26.dp))
            CircularProgressIndicator(color = ElectricBlue, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
            Spacer(Modifier.height(12.dp))
            Text(status, color = SecondaryText, fontSize = 12.sp)
        }
    }
}

@Composable
private fun WelcomeScreen(onGetStarted: () -> Unit, onSignIn: () -> Unit) {
    PageBackground {
        Column(
            Modifier.fillMaxSize().padding(horizontal = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            BrandMark(large = true)
            Spacer(Modifier.height(34.dp))
            Text("Welcome to NUVORA", color = IceWhite, fontSize = 28.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(10.dp))
            Text("Connect with your people. Anywhere, anytime.", color = SecondaryText, fontSize = 15.sp)
            Spacer(Modifier.height(36.dp))
            FeaturePill("✦", "Private by design")
            FeaturePill("⌁", "Real-time conversations")
            FeaturePill("◉", "Your messages stay on your device")
            Spacer(Modifier.height(28.dp))
            PrimaryButton("Get started", false, onGetStarted)
            TextButton(onClick = onSignIn) { Text("Sign in", color = IceWhite) }
        }
    }
}

@Composable
private fun LoginScreen(
    state: AppState,
    onLogin: (String, String) -> Unit,
    onRegister: () -> Unit,
    onRecovery: () -> Unit,
) {
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    AuthLayout(
        eyebrow = "WELCOME BACK",
        title = "Your people,\none tap away.",
        subtitle = "Sign in to continue.",
        state = state,
    ) {
        NuvoraField(username, { username = it }, "Username")
        Spacer(Modifier.height(12.dp))
        NuvoraField(password, { password = it }, "Password", password = true)
        TextButton(
            onClick = onRecovery,
            modifier = Modifier.align(Alignment.End),
        ) { Text("Forgot password?", color = ElectricBlue, fontSize = 13.sp) }
        PrimaryButton("Sign in", state.busy) { onLogin(username, password) }
        TextButton(onClick = onRegister, modifier = Modifier.align(Alignment.CenterHorizontally)) {
            Text("Create account", color = SecondaryText)
        }
    }
}

@Composable
private fun RegisterScreen(
    state: AppState,
    onRegister: (String, String, String, Boolean) -> Unit,
    onLogin: () -> Unit,
) {
    var nickname by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var accepted by remember { mutableStateOf(false) }
    AuthLayout(
        eyebrow = "JOIN NUVORA",
        title = "Create your\naccount.",
        subtitle = "A username, a display name, and a strong password.",
        state = state,
    ) {
        NuvoraField(username, { username = it }, "Username")
        Spacer(Modifier.height(10.dp))
        NuvoraField(nickname, { nickname = it }, "Display name")
        Spacer(Modifier.height(10.dp))
        NuvoraField(password, { password = it }, "Password", password = true)
        Spacer(Modifier.height(14.dp))
        Text(
            "12–128 characters, with at least one letter and one number.",
            color = SecondaryText,
            fontSize = 12.sp,
            lineHeight = 17.sp,
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(checked = accepted, onCheckedChange = { accepted = it })
            Text(
                "I agree to the Terms, Privacy Policy, and Community Guidelines.",
                color = SecondaryText,
                fontSize = 11.sp,
                lineHeight = 15.sp,
            )
        }
        Spacer(Modifier.height(16.dp))
        PrimaryButton("Create account", state.busy || !accepted) { onRegister(username, nickname, password, accepted) }
        TextButton(onClick = onLogin, modifier = Modifier.align(Alignment.CenterHorizontally)) {
            Text("Already registered? Sign in", color = SecondaryText)
        }
    }
}

@Composable
private fun RecoveryScreen(
    state: AppState,
    onRequest: (String, String) -> Unit,
    onReset: (String, String, String) -> Unit,
    onBack: () -> Unit,
    onSignedIn: () -> Unit,
) {
    var username by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    AuthLayout(
        eyebrow = "ACCOUNT RECOVERY",
        title = "Recover access.",
        subtitle = "Recovery requests are reviewed by the platform administrator.",
        state = state,
        onBack = onBack,
    ) {
        NuvoraField(username, { username = it }, "Username")
        Spacer(Modifier.height(10.dp))
        NuvoraField(email, { email = it }, "Recovery email", keyboardType = KeyboardType.Email)
        Spacer(Modifier.height(12.dp))
        SecondaryButton("Request recovery", state.busy) { onRequest(username, email) }
        Spacer(Modifier.height(20.dp))
        HorizontalDivider(color = Color(0xFF27375E))
        Spacer(Modifier.height(18.dp))
        Text("Have an approved recovery code?", color = IceWhite, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(12.dp))
        NuvoraField(code, { code = it }, "One-time code")
        Spacer(Modifier.height(10.dp))
        NuvoraField(password, { password = it }, "New password", password = true)
        Spacer(Modifier.height(14.dp))
        PrimaryButton("Reset password", state.busy) { onReset(username, code, password) }
        if (state.session != null) {
            TextButton(onClick = onSignedIn) { Text("Continue to NUVORA", color = IceWhite) }
        }
    }
}

@Composable
private fun AuthLayout(
    eyebrow: String,
    title: String,
    subtitle: String,
    state: AppState,
    onBack: (() -> Unit)? = null,
    content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit,
) {
    PageBackground {
        Column(
            Modifier.fillMaxSize()
                .padding(horizontal = 22.dp, vertical = 18.dp)
                .padding(WindowInsets.ime.asPaddingValues())
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.Top,
        ) {
            if (onBack != null) TextButton(onClick = onBack) { Text("‹  Back", color = SecondaryText) }
            BrandMark()
            Spacer(Modifier.height(24.dp))
            Text(eyebrow, color = ElectricBlue, fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
            Spacer(Modifier.height(10.dp))
            Text(title, color = IceWhite, fontSize = 32.sp, lineHeight = 37.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(8.dp))
            Text(subtitle, color = SecondaryText, fontSize = 14.sp)
            Spacer(Modifier.height(22.dp))
            GlassCard { content() }
            Feedback(state)
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun HomeHub(
    state: AppState,
    viewModel: AccountViewModel,
    onOpenChat: (String, String) -> Unit,
    onOpenGroup: (String) -> Unit,
    onOpenChannel: (String) -> Unit,
    onCreateGroup: () -> Unit,
    onCreateChannel: () -> Unit,
    onProfile: () -> Unit,
    onNotifications: () -> Unit,
) {
    var tab by remember { mutableStateOf("Chats") }
    LaunchedEffect(tab) {
        when (tab) {
            "Groups" -> viewModel.loadGroups()
            "Channels" -> viewModel.loadChannels()
            "Settings" -> viewModel.loadPrivacy()
        }
    }
    PageBackground {
        Column(
            Modifier.fillMaxSize()
                .padding(WindowInsets.navigationBars.asPaddingValues()),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("NUVORA", color = IceWhite, fontWeight = FontWeight.Bold, letterSpacing = 2.4.sp, fontSize = 18.sp)
                    Text("Beyond messages. Beyond distance.", color = SecondaryText, fontSize = 10.sp)
                }
                TextButton(onClick = onNotifications) { Text("♧", color = IceWhite, fontSize = 21.sp) }
                TextButton(onClick = onProfile) { Text(state.profile?.nickname?.take(1)?.uppercase() ?: "◉", color = IceWhite) }
            }
            ConnectionBanner(state.connection, state.encryptionReady)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (tab) {
                    "Chats" -> ChatsPage(state, onOpenChat, onContacts = { tab = "Contacts" }, onRefresh = viewModel::refresh)
                    "Contacts" -> ContactsPage(
                        state = state,
                        onSearch = viewModel::loadContact,
                        onOpen = { user -> onOpenChat(user.id, user.nickname) },
                    )
                    "Groups" -> GroupsPage(state, viewModel, onCreateGroup, onOpenGroup)
                    "Channels" -> ChannelsPage(
                        state = state,
                        viewModel = viewModel,
                        onCreate = { viewModel.startChannelCreation(); onCreateChannel() },
                        onOpenChannel = onOpenChannel,
                    )
                    "Calls" -> UnsupportedPage(
                        title = "Voice & video calls",
                        subtitle = "Calling is not available from the connected backend yet. NUVORA will not start a fake call.",
                        icon = "⌕",
                    )
                    else -> SettingsPage(
                        state = state,
                        onPrivacy = viewModel::setPrivacy,
                        onLogout = viewModel::logout,
                        onProfile = onProfile,
                        onNotifications = onNotifications,
                    )
                }
            }
            BottomNavigation(selected = tab, onSelect = { tab = it })
        }
    }
}

@Composable
private fun ChatsPage(
    state: AppState,
    onOpenChat: (String, String) -> Unit,
    onContacts: () -> Unit,
    onRefresh: () -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Chats", color = IceWhite, fontSize = 27.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            TextButton(onClick = onRefresh) { Text("Sync", color = ElectricBlue) }
            TextButton(onClick = onContacts) { Text("+ New", color = IceWhite) }
        }
        if (state.conversations.isEmpty()) {
            EmptyState(
                icon = "✦",
                title = "Your conversations start here",
                subtitle = "Find someone by username to begin an encrypted conversation.",
                action = "Find people",
                onAction = onContacts,
            )
        } else {
            LazyColumn(Modifier.weight(1f), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 12.dp)) {
                items(state.conversations, key = { it.id }) { chat ->
                    ChatRow(chat) { onOpenChat(chat.id, chat.nickname) }
                }
            }
        }
        Feedback(state)
    }
}

@Composable
private fun ChatRow(chat: Conversation, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PhotoAvatar(chat.nickname, chat.photoUrl, 48.dp)
        Spacer(Modifier.width(13.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(chat.nickname, color = IceWhite, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                PresenceLabel(chat.online, chat.lastSeenAt, compact = true)
            }
            Text("🔒  Encrypted conversation", color = SecondaryText, fontSize = 12.sp)
        }
        Text("›", color = SecondaryText, fontSize = 22.sp)
    }
}

@Composable
private fun ContactsPage(
    state: AppState,
    onSearch: (String) -> Unit,
    onOpen: (UserProfile) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    Column(Modifier.fillMaxSize().padding(horizontal = 18.dp)) {
        Text("Contacts", color = IceWhite, fontSize = 27.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(14.dp))
        NuvoraField(query, { query = it }, "Search by username", leading = "⌕")
        Spacer(Modifier.height(10.dp))
        PrimaryButton("Find user", state.busy) { onSearch(query) }
        state.contact?.let { user ->
            Spacer(Modifier.height(18.dp))
            GlassCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Avatar(user.nickname, large = true)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(user.nickname, color = IceWhite, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
                        Text("@${user.username}", color = SecondaryText, fontSize = 13.sp)
                        PresenceLabel(user.online, user.lastSeenAt)
                    }
                }
                Spacer(Modifier.height(16.dp))
                PrimaryButton("Message securely", false) { onOpen(user) }
            }
        }
        if (state.contacts.isNotEmpty()) {
            Spacer(Modifier.height(18.dp))
            Text("Saved contacts", color = IceWhite, fontWeight = FontWeight.SemiBold)
            LazyColumn(Modifier.weight(1f)) {
                items(state.contacts.distinctBy { it.id }, key = { it.id }) { user ->
                    Row(
                        Modifier.fillMaxWidth().clickable { onOpen(user) }.padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        PhotoAvatar(user.nickname, user.photoUrl, 48.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(user.nickname, color = IceWhite)
                            Text("@${user.username}", color = SecondaryText, fontSize = 11.sp)
                        }
                        PresenceLabel(user.online, user.lastSeenAt, compact = true)
                    }
                }
            }
        }
        Feedback(state)
    }
}

@Composable
private fun GroupsPage(
    state: AppState,
    viewModel: AccountViewModel,
    onCreate: () -> Unit,
    onOpenGroup: (String) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    Column(Modifier.fillMaxSize().padding(horizontal = 18.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Groups", color = IceWhite, fontSize = 27.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            TextButton(onClick = onCreate) { Text("+ Create", color = ElectricBlue) }
        }
        NuvoraField(query, { query = it }, "Discover groups", leading = "⌕")
        Spacer(Modifier.height(8.dp))
        SecondaryButton("Search groups", state.busy) { viewModel.searchGroups(query) }
        LazyColumn(Modifier.weight(1f), contentPadding = androidx.compose.foundation.layout.PaddingValues(vertical = 10.dp)) {
            if (query.isBlank()) {
                items(state.groups, key = { it.id }) { group ->
                    GroupRow(group.name, group.memberCount, true, photoUrl = group.photoUrl) {
                        onOpenGroup(group.id)
                    }
                }
            } else {
                items(state.discoveredGroups, key = { it.id }) { group ->
                    GroupRow(group.name, group.memberCount, group.isMember, photoUrl = group.photoUrl) {
                        if (group.isMember) onOpenGroup(group.id) else viewModel.joinGroup(group.id)
                    }
                }
            }
        }
        if (state.groups.isEmpty() && state.discoveredGroups.isEmpty()) {
            Text("Create a group or search for a community.", color = SecondaryText, fontSize = 13.sp)
        }
        Feedback(state)
    }
}

@Composable
private fun ChannelsPage(
    state: AppState,
    viewModel: AccountViewModel,
    onCreate: () -> Unit,
    onOpenChannel: (String) -> Unit,
) {
    var query by remember { mutableStateOf("") }
    Column(Modifier.fillMaxSize().padding(horizontal = 18.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                "Channels",
                color = IceWhite,
                fontSize = 27.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onCreate) { Text("+ Create", color = ElectricBlue) }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            NuvoraField(query, { query = it }, "Discover public channels", leading = "⌕", modifier = Modifier.weight(1f))
            TextButton(onClick = { viewModel.searchChannels(query) }) { Text("Search", color = ElectricBlue) }
        }
        Text("Your channels", color = IceWhite, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 8.dp))
        if (state.channels.isEmpty()) {
            Text("Create a channel, subscribe to a public channel, or accept a private invitation.", color = SecondaryText, fontSize = 12.sp)
        }
        LazyColumn(
            Modifier.weight(1f),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(vertical = 6.dp),
        ) {
            items(state.channels, key = { it.id }) { channel ->
                ChannelRow(
                    name = channel.name,
                    description = channel.description,
                    subscribers = channel.subscriberCount,
                    isPrivate = !channel.isPublic,
                    role = channel.role,
                    action = "Open",
                ) { onOpenChannel(channel.id) }
            }
            if (state.discoveredChannels.isNotEmpty()) {
                item {
                    Text("Discover", color = IceWhite, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(vertical = 8.dp))
                }
            }
            items(state.discoveredChannels, key = { "discover-${it.id}" }) { channel ->
                ChannelRow(
                    name = channel.name,
                    description = channel.description,
                    subscribers = channel.subscriberCount,
                    isPrivate = false,
                    role = null,
                    action = if (channel.isSubscribed) "Open" else "Subscribe",
                ) {
                    if (channel.isSubscribed) onOpenChannel(channel.id)
                    else viewModel.subscribeChannel(channel.id)
                }
            }
        }
        Feedback(state)
    }
}

@Composable
private fun ChannelRow(
    name: String,
    description: String,
    subscribers: Int,
    isPrivate: Boolean,
    role: String?,
    action: String,
    onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Avatar(name, size = 46.dp)
        Spacer(Modifier.width(11.dp))
        Column(Modifier.weight(1f)) {
            Text(name, color = IceWhite, fontWeight = FontWeight.SemiBold)
            Text(
                description.ifBlank { if (isPrivate) "Private channel" else "Public channel" },
                color = SecondaryText,
                fontSize = 11.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text("$subscribers subscribers${role?.let { " · $it" }.orEmpty()}", color = SecondaryText, fontSize = 10.sp)
        }
        Text(action, color = if (action == "Open") OnlineGreen else ElectricBlue, fontSize = 12.sp)
    }
}

@Composable
private fun CreateChannelScreen(
    state: AppState,
    onAddMember: (String) -> Unit,
    onRemoveMember: (String) -> Unit,
    onCreate: (String, String, Boolean) -> Unit,
    onBack: () -> Unit,
) {
    var name by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    var isPublic by remember { mutableStateOf(true) }
    PageBackground {
        Column(
            Modifier.fillMaxSize().padding(horizontal = 18.dp, vertical = 12.dp),
        ) {
            BackHeader("Create channel", onBack)
            Spacer(Modifier.height(12.dp))
            GlassCard {
                NuvoraField(name, { if (it.length <= 48) name = it }, "Channel name")
                Spacer(Modifier.height(10.dp))
                NuvoraField(
                    description,
                    { if (it.length <= 500) description = it },
                    "Description",
                    singleLine = false,
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Public channel", color = IceWhite, fontWeight = FontWeight.SemiBold)
                        Text(
                            if (isPublic) "Anyone can discover and subscribe."
                            else "Only invited members can access this channel.",
                            color = SecondaryText,
                            fontSize = 11.sp,
                        )
                    }
                    Switch(checked = isPublic, onCheckedChange = { isPublic = it })
                }
                if (!isPublic) {
                    Text("Invite members", color = IceWhite, fontWeight = FontWeight.SemiBold)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        NuvoraField(
                            username,
                            { username = it },
                            "Member username",
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(
                            onClick = { onAddMember(username); username = "" },
                            enabled = !state.busy && username.isNotBlank(),
                        ) { Text("Add", color = ElectricBlue) }
                    }
                    state.selectedMembers.forEach { member ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("@${member.username}", color = IceWhite, modifier = Modifier.weight(1f))
                            TextButton(onClick = { onRemoveMember(member.id) }) {
                                Text("Remove", color = ErrorRed)
                            }
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
                PrimaryButton("Create channel", state.busy || name.trim().length < 2) {
                    onCreate(name, description, isPublic)
                }
            }
            Feedback(state)
        }
    }
}

@Composable
private fun CreateGroupScreen(
    state: AppState,
    onPhoto: (String?, String?) -> Unit,
    onPhotoError: (Throwable) -> Unit,
    onAddMember: (String) -> Unit,
    onRemoveMember: (String) -> Unit,
    onCreate: (String) -> Unit,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    var name by remember { mutableStateOf("") }
    var username by remember { mutableStateOf("") }
    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri: Uri? ->
        if (uri != null) {
            runCatching { readImage(context, uri) }
                .onSuccess { (type, image) -> onPhoto(image, type) }
                .onFailure(onPhotoError)
        }
    }
    PageBackground {
        Column(Modifier.fillMaxSize().padding(horizontal = 18.dp, vertical = 12.dp)) {
            BackHeader("New group", onBack)
            Spacer(Modifier.height(12.dp))
            GlassCard {
                Text("Group photo", color = IceWhite, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    PhotoAvatar(
                        "G",
                        state.groupPhotoBase64?.let { "data:${state.groupPhotoType};base64,$it" },
                        54.dp,
                    )
                    Spacer(Modifier.width(12.dp))
                    SecondaryButton(
                        if (state.groupPhotoBase64 == null) "Choose a photo" else "Change photo",
                        false,
                    ) { imagePicker.launch("image/*") }
                }
                Spacer(Modifier.height(14.dp))
                NuvoraField(name, { name = it }, "Group name")
                Spacer(Modifier.height(14.dp))
                Text("Add members", color = IceWhite, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(8.dp))
                NuvoraField(username, { username = it }, "Member username")
                Spacer(Modifier.height(8.dp))
                SecondaryButton("Add member", state.busy) { onAddMember(username); username = "" }
                state.selectedMembers.forEach { member ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("@${member.username}", color = IceWhite, modifier = Modifier.weight(1f))
                        TextButton(onClick = { onRemoveMember(member.id) }) { Text("Remove", color = ErrorRed) }
                    }
                }
                Spacer(Modifier.height(16.dp))
                PrimaryButton("Create group", state.busy) { onCreate(name) }
            }
            Feedback(state)
            Spacer(Modifier.weight(1f))
        }
    }
}

@Composable
private fun ConversationScreen(
    state: AppState,
    onBack: () -> Unit,
    onSend: (String) -> Unit,
    onTrust: () -> Unit,
    onRefresh: () -> Unit,
) {
    var text by remember { mutableStateOf("") }
    val contact = state.contact
    PageBackground {
        Column(
            Modifier.fillMaxSize()
                .padding(WindowInsets.navigationBars.asPaddingValues())
                .padding(WindowInsets.ime.asPaddingValues()),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onBack) { Text("‹", color = IceWhite, fontSize = 26.sp) }
                PhotoAvatar(contact?.nickname ?: "?", contact?.photoUrl, 40.dp)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(contact?.nickname ?: "Conversation", color = IceWhite, fontWeight = FontWeight.SemiBold)
                    PresenceLabel(contact?.online, contact?.lastSeenAt)
                }
                TextButton(onClick = onRefresh) { Text("↻", color = ElectricBlue, fontSize = 21.sp) }
            }
            HorizontalDivider(color = Color(0xFF1D2A4E))
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 7.dp),
                horizontalArrangement = Arrangement.Center,
            ) {
                Text(
                    if (state.contactKeyVerified) "🔒  Safety code verified on this device"
                    else "🔐  Encrypted messages • verify identity before sending",
                    color = if (state.contactKeyVerified) OnlineGreen else SecondaryText,
                    fontSize = 10.sp,
                )
            }
            if (!state.contactKeyVerified) {
                GlassCard {
                    Text("Verify contact identity", color = IceWhite, fontWeight = FontWeight.SemiBold)
                    Spacer(Modifier.height(6.dp))
                    Text(
                        if (contact?.encryptionFingerprint == null) {
                            "This account has not published an encryption key yet. Messages cannot be sent securely."
                        } else {
                            "Compare this safety code with ${contact.nickname} using a separate trusted channel. Only verify it if both devices show the same code."
                        },
                        color = SecondaryText,
                        fontSize = 12.sp,
                    )
                    contact?.encryptionFingerprint?.let { fingerprint ->
                        Spacer(Modifier.height(8.dp))
                        Text(
                            fingerprint.chunked(4).joinToString(" "),
                            color = IceWhite,
                            fontSize = 12.sp,
                            lineHeight = 18.sp,
                        )
                        Spacer(Modifier.height(8.dp))
                        SecondaryButton("I compared this safety code", state.busy, onTrust)
                    }
                }
            }
            if (state.messages.isEmpty()) {
                EmptyState(
                    icon = "✦",
                    title = "Say hello",
                    subtitle = "Messages are encrypted on this device. The server only holds an unread encrypted envelope temporarily.",
                )
            } else {
                LazyColumn(
                    Modifier.weight(1f).fillMaxWidth(),
                    reverseLayout = false,
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 14.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    items(state.messages, key = { it.id }) { message ->
                        MessageBubble(message)
                    }
                }
            }
            state.notice?.let {
                Text(it, color = SecondaryText, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 15.dp, vertical = 4.dp))
            }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = text,
                    onValueChange = { if (it.length <= 2000) text = it },
                    modifier = Modifier.weight(1f),
                    placeholder = { Text("Type a message…", color = SecondaryText) },
                    shape = RoundedCornerShape(24.dp),
                    colors = fieldColors(),
                    maxLines = 4,
                )
                Spacer(Modifier.width(8.dp))
                Button(
                    onClick = {
                        val outgoing = text
                        if (outgoing.isNotBlank()) {
                            onSend(outgoing)
                            text = ""
                        }
                    },
                    enabled = text.isNotBlank() && !state.busy && state.contactKeyVerified,
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = ElectricViolet),
                    modifier = Modifier.size(48.dp),
                ) { Text("➤", color = IceWhite) }
            }
            Feedback(state)
        }
    }
}

@Composable
private fun GroupConversationScreen(
    state: AppState,
    onBack: () -> Unit,
    onSend: (String) -> Unit,
    onTrustMember: (String) -> Unit,
) {
    var text by remember { mutableStateOf("") }
    val currentUserId = state.session?.id
    val recipients = state.groupParticipants.filterNot { it.id == currentUserId }
    val channel = state.activeChannel
    val canSend = recipients.isNotEmpty() && recipients.all { it.verified && it.publicKey != null } &&
        (channel == null || channel.role == "owner" || channel.role == "admin")
    PageBackground {
        Column(
            Modifier.fillMaxSize()
                .padding(WindowInsets.navigationBars.asPaddingValues())
                .padding(WindowInsets.ime.asPaddingValues()),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = onBack) { Text("‹", color = IceWhite, fontSize = 26.sp) }
                PhotoAvatar(state.activeGroup?.name ?: "Group", state.activeGroup?.photoUrl, 40.dp)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(state.activeGroup?.name ?: "Group conversation", color = IceWhite, fontWeight = FontWeight.SemiBold)
                    Text(
                        if (channel == null) {
                            "${state.activeGroup?.memberCount ?: state.groupParticipants.size} members · encrypted text"
                        } else {
                            "${channel.subscriberCount} subscribers · ${if (channel.isPublic) "public" else "private"} channel"
                        },
                        color = SecondaryText,
                        fontSize = 11.sp,
                    )
                }
            }
            HorizontalDivider(color = Color(0xFF1D2A4E))
            LazyRow(
                Modifier.fillMaxWidth().height(174.dp),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(state.groupParticipants, key = { it.id }) { member ->
                    Column(
                        Modifier.width(284.dp)
                            .background(Panel.copy(alpha = 0.94f), RoundedCornerShape(18.dp))
                            .padding(12.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(member.nickname, color = IceWhite, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                            PresenceLabel(member.online, member.lastSeenAt, compact = true)
                        }
                        Text("@${member.username}", color = SecondaryText, fontSize = 10.sp)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            when {
                                member.encryptionFingerprint == null -> "Encryption key not registered"
                                member.verified -> "Safety code pinned on this device"
                                else -> member.encryptionFingerprint.chunked(4).joinToString(" ")
                            },
                            color = if (member.verified) OnlineGreen else SecondaryText,
                            fontSize = 9.sp,
                            lineHeight = 12.sp,
                        )
                        if (member.id != currentUserId && !member.verified && member.encryptionFingerprint != null) {
                            Spacer(Modifier.height(5.dp))
                            Text(
                                "Compare with this member over a separate trusted channel before confirming.",
                                color = SecondaryText,
                                fontSize = 9.sp,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            TextButton(
                                onClick = { onTrustMember(member.id) },
                                enabled = !state.busy,
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 2.dp, vertical = 0.dp),
                            ) { Text("I compared this code", color = ElectricBlue, fontSize = 10.sp) }
                        }
                    }
                }
            }
            if (state.messages.isEmpty()) {
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    Text(
                        if (channel == null) {
                            "Encrypted group messages appear here after members verify one another."
                        } else {
                            "Encrypted channel posts from verified subscribers appear here."
                        },
                        color = SecondaryText,
                        fontSize = 12.sp,
                    )
                }
            } else {
                LazyColumn(
                    Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 14.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    items(state.messages, key = { it.id }) { message -> MessageBubble(message) }
                }
            }
            state.notice?.let {
                Text(it, color = SecondaryText, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 15.dp, vertical = 4.dp))
            }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = text,
                    onValueChange = { if (it.length <= 2000) text = it },
                    modifier = Modifier.weight(1f),
                    placeholder = {
                        Text(
                            when {
                                channel != null && channel.role !in setOf("owner", "admin") -> "Subscribers cannot publish"
                                canSend && channel != null -> "Publish encrypted update…"
                                canSend -> "Message the group…"
                                else -> "Verify every member to send"
                            },
                            color = SecondaryText,
                        )
                    },
                    shape = RoundedCornerShape(24.dp),
                    colors = fieldColors(),
                    maxLines = 4,
                )
                Spacer(Modifier.width(8.dp))
                Button(
                    onClick = {
                        val outgoing = text
                        if (outgoing.isNotBlank()) {
                            onSend(outgoing)
                            text = ""
                        }
                    },
                    enabled = text.isNotBlank() && !state.busy && canSend,
                    shape = CircleShape,
                    colors = ButtonDefaults.buttonColors(containerColor = ElectricViolet),
                    modifier = Modifier.size(48.dp),
                ) { Text("➤", color = IceWhite) }
            }
            Feedback(state)
        }
    }
}

@Composable
private fun MessageBubble(message: LocalMessage) {
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = if (message.outgoing) Arrangement.End else Arrangement.Start,
    ) {
        Column(
            Modifier.fillMaxWidth(0.84f)
                .background(
                    brush = if (message.outgoing) Brush.linearGradient(listOf(ElectricBlue, ElectricViolet))
                    else Brush.linearGradient(listOf(PanelLight, Panel)),
                    shape = RoundedCornerShape(
                        topStart = 17.dp,
                        topEnd = 17.dp,
                        bottomEnd = if (message.outgoing) 5.dp else 17.dp,
                        bottomStart = if (message.outgoing) 17.dp else 5.dp,
                    ),
                )
                .padding(horizontal = 13.dp, vertical = 10.dp),
        ) {
            Text(message.text, color = IceWhite, fontSize = 15.sp, lineHeight = 20.sp)
            Spacer(Modifier.height(3.dp))
            Row(Modifier.align(Alignment.End), verticalAlignment = Alignment.CenterVertically) {
                Text(messageTime(message.createdAt), color = IceWhite.copy(alpha = 0.68f), fontSize = 9.sp)
                if (message.outgoing) {
                    Spacer(Modifier.width(4.dp))
                    val color = when (message.status) {
                        "read" -> Color(0xFF85E6FF)
                        "delivered" -> IceWhite
                        else -> IceWhite.copy(alpha = 0.65f)
                    }
                    Text(
                        when (message.status) {
                            "read", "delivered" -> "✓✓"
                            "sent" -> "✓"
                            else -> "◷"
                        },
                        color = color,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }
    }
}

@Composable
private fun ProfileScreen(
    state: AppState,
    onBack: () -> Unit,
    onSettings: () -> Unit,
    onPhoto: (String, String) -> Unit,
    onPhotoError: (Throwable) -> Unit,
) {
    val context = LocalContext.current
    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) {
            runCatching { readImage(context, uri) }
                .onSuccess { (type, image) -> onPhoto(type, image) }
                .onFailure(onPhotoError)
        }
    }
    PageBackground {
        Column(Modifier.fillMaxSize().padding(horizontal = 18.dp, vertical = 12.dp)) {
            BackHeader("My profile", onBack)
            Spacer(Modifier.height(18.dp))
            GlassCard {
                Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    PhotoAvatar(
                        name = state.profile?.nickname ?: state.session?.nickname.orEmpty(),
                        photoUrl = state.profile?.photoUrl,
                        size = 86.dp,
                    )
                    Spacer(Modifier.height(14.dp))
                    Text(state.profile?.nickname ?: state.session?.nickname.orEmpty(), color = IceWhite, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                    Text("@${state.profile?.username ?: state.session?.username.orEmpty()}", color = SecondaryText)
                    Spacer(Modifier.height(12.dp))
                    PresenceLabel(state.profile?.online, state.profile?.lastSeenAt)
                    Spacer(Modifier.height(12.dp))
                    SecondaryButton("Change profile photo", state.busy) { imagePicker.launch("image/*") }
                }
            }
            Spacer(Modifier.height(14.dp))
            GlassCard {
                ProfileFact("Account", state.session?.username ?: "—")
                ProfileFact("Private messages", "Encrypted on device")
                ProfileFact("Delivery", "Temporary encrypted relay")
                ProfileFact("History", "Stored on this device")
            }
            Spacer(Modifier.height(12.dp))
            SecondaryButton("Account settings", false, onSettings)
        }
    }
}

@Composable
private fun SettingsScreen(
    state: AppState,
    onBack: () -> Unit,
    onPrivacy: (Boolean) -> Unit,
    onLogout: () -> Unit,
) {
    PageBackground {
        Column(Modifier.fillMaxSize().padding(horizontal = 18.dp, vertical = 12.dp)) {
            BackHeader("Settings", onBack)
            Spacer(Modifier.height(15.dp))
            GlassCard {
                Text("Privacy & security", color = IceWhite, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                Spacer(Modifier.height(10.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Show online and last seen", color = IceWhite, fontSize = 14.sp)
                        Text("When off, others will not see your presence.", color = SecondaryText, fontSize = 11.sp)
                    }
                    Switch(checked = state.privacyVisible, onCheckedChange = onPrivacy)
                }
                HorizontalDivider(color = Color(0xFF27375E), modifier = Modifier.padding(vertical = 10.dp))
                Text("Encryption", color = IceWhite, fontWeight = FontWeight.SemiBold)
                Text(
                    if (state.encryptionReady) "This device has a registered RSA encryption key."
                    else "Encryption key registration is unavailable while offline.",
                    color = if (state.encryptionReady) OnlineGreen else SecondaryText,
                    fontSize = 12.sp,
                )
            }
            Spacer(Modifier.height(12.dp))
            Text("Messages are cached locally with device-keystore encryption. The server temporarily relays encrypted messages until the recipient stores them.", color = SecondaryText, fontSize = 12.sp, lineHeight = 17.sp)
            Spacer(Modifier.weight(1f))
            SecondaryButton("Sign out", false, onLogout)
            Feedback(state)
        }
    }
}

@Composable
private fun SettingsPage(
    state: AppState,
    onPrivacy: (Boolean) -> Unit,
    onLogout: () -> Unit,
    onProfile: () -> Unit,
    onNotifications: () -> Unit,
) {
    Column(Modifier.fillMaxSize().padding(horizontal = 18.dp)) {
        Text("Settings", color = IceWhite, fontSize = 27.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(12.dp))
        GlassCard {
            Text("Privacy & security", color = IceWhite, fontWeight = FontWeight.SemiBold)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Show online and last seen", color = SecondaryText, modifier = Modifier.weight(1f), fontSize = 12.sp)
                Switch(checked = state.privacyVisible, onCheckedChange = onPrivacy)
            }
            Text(
                if (state.encryptionReady) "Device encryption key is registered"
                else "Waiting to register this device's encryption key",
                color = if (state.encryptionReady) OnlineGreen else SecondaryText,
                fontSize = 11.sp,
            )
        }
        Spacer(Modifier.height(12.dp))
        SettingRow("Account", "Profile and username", "◉", onProfile)
        SettingRow("Notifications", "New message alerts", "♧", onNotifications)
        Text("Message text stays in this app's encrypted local cache. Only temporary encrypted envelopes are relayed through the server.", color = SecondaryText, fontSize = 11.sp, lineHeight = 16.sp)
        Spacer(Modifier.weight(1f))
        SecondaryButton("Sign out", false, onLogout)
        Feedback(state)
    }
}

@Composable
private fun NotificationsScreen(state: AppState, onBack: () -> Unit, onRefresh: () -> Unit) {
    PageBackground {
        Column(Modifier.fillMaxSize().padding(horizontal = 18.dp, vertical = 12.dp)) {
            BackHeader("Notifications", onBack, action = "Refresh", onAction = onRefresh)
            if (state.notifications.isEmpty()) {
                EmptyState(icon = "♧", title = "You're all caught up", subtitle = "Notifications from this server will appear here.")
            } else {
                LazyColumn(Modifier.weight(1f)) {
                    items(state.notifications, key = { it.id }) { notification ->
                        GlassCard {
                            Text(notification.body, color = IceWhite, fontSize = 14.sp)
                            Spacer(Modifier.height(4.dp))
                            Text(notification.createdAt, color = SecondaryText, fontSize = 10.sp)
                        }
                    }
                }
            }
            Feedback(state)
        }
    }
}

@Composable
private fun UnsupportedPage(title: String, subtitle: String, icon: String) {
    Column(
        Modifier.fillMaxSize().padding(22.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(icon, color = ElectricBlue, fontSize = 38.sp)
        Spacer(Modifier.height(12.dp))
        Text(title, color = IceWhite, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        Text(subtitle, color = SecondaryText, fontSize = 13.sp, lineHeight = 18.sp)
    }
}

@Composable
private fun BottomNavigation(selected: String, onSelect: (String) -> Unit) {
    val options = listOf("Chats" to "◉", "Contacts" to "♙", "Groups" to "♧", "Channels" to "◎", "Calls" to "⌕", "Settings" to "⚙")
    HorizontalDivider(color = Color(0xFF26355C))
    Row(
        Modifier.fillMaxWidth().background(Color(0xFF080D23).copy(alpha = 0.96f)).padding(vertical = 6.dp),
        horizontalArrangement = Arrangement.SpaceEvenly,
    ) {
        options.forEach { (label, icon) ->
            Column(
                Modifier.weight(1f).clickable { onSelect(label) }.padding(vertical = 4.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(icon, color = if (selected == label) ElectricBlue else SecondaryText, fontSize = 17.sp)
                Text(label, color = if (selected == label) IceWhite else SecondaryText, fontSize = 9.sp)
            }
        }
    }
}

@Composable
private fun GroupRow(
    name: String,
    members: Int,
    isMember: Boolean?,
    photoUrl: String? = null,
    onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable(enabled = isMember != null) { onClick() }
            .padding(vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PhotoAvatar(name, photoUrl, 48.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(name, color = IceWhite, fontWeight = FontWeight.SemiBold)
            Text("$members members · group", color = SecondaryText, fontSize = 11.sp)
        }
        if (isMember == false) Text("Join", color = ElectricBlue, fontSize = 12.sp)
        else Text("Joined", color = OnlineGreen, fontSize = 11.sp)
    }
}

@Composable
private fun FeaturePill(icon: String, label: String) {
    Row(
        Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(icon, color = ElectricBlue, fontSize = 18.sp)
        Spacer(Modifier.width(12.dp))
        Text(label, color = SecondaryText, fontSize = 14.sp)
    }
}

@Composable
private fun Avatar(name: String, large: Boolean = false, size: androidx.compose.ui.unit.Dp = if (large) 72.dp else 48.dp) {
    Box(
        Modifier.size(size).background(
            Brush.linearGradient(listOf(ElectricBlue, ElectricViolet)),
            CircleShape,
        ),
        contentAlignment = Alignment.Center,
    ) {
        Text(name.take(1).uppercase(), color = IceWhite, fontSize = if (large) 27.sp else 18.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun PhotoAvatar(name: String, photoUrl: String?, size: androidx.compose.ui.unit.Dp) {
    val bitmap = remember(photoUrl) {
        runCatching {
            val encoded = photoUrl?.substringAfter("base64,") ?: return@runCatching null
            val bytes = Base64.decode(encoded, Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
        }.getOrNull()
    }
    if (bitmap == null) {
        Avatar(name, size = size)
    } else {
        Image(
            bitmap = bitmap,
            contentDescription = "$name profile photo",
            modifier = Modifier.size(size).clip(CircleShape),
        )
    }
}

@Composable
private fun PresenceLabel(online: Boolean?, lastSeenAt: String?, compact: Boolean = false) {
    val text = when (online) {
        true -> "Online"
        false -> if (lastSeenAt.isNullOrBlank()) "Offline" else "Last seen ${formatPresenceTime(lastSeenAt)}"
        null -> "Last seen hidden"
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (online == true) {
            Box(Modifier.size(6.dp).background(OnlineGreen, CircleShape))
            Spacer(Modifier.width(5.dp))
        }
        Text(
            text,
            color = if (online == true) OnlineGreen else SecondaryText,
            fontSize = if (compact) 9.sp else 11.sp,
        )
    }
}

private fun formatPresenceTime(timestamp: String): String = try {
    java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", java.util.Locale.US)
        .apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
        .parse(timestamp)
        ?.let {
            java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(it)
        } ?: "recently"
} catch (_: Exception) {
    "recently"
}

@Composable
private fun ConnectionBanner(status: String, encryptionReady: Boolean) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val color = if (status == "Connected") OnlineGreen else SecondaryText
        Box(Modifier.size(6.dp).background(color, CircleShape))
        Spacer(Modifier.width(6.dp))
        Text(status, color = color, fontSize = 10.sp)
        Spacer(Modifier.weight(1f))
        Text(
            if (encryptionReady) "DEVICE ENCRYPTION ON" else "CONNECTING SECURELY",
            color = ElectricBlue,
            fontSize = 9.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun EmptyState(
    icon: String,
    title: String,
    subtitle: String,
    action: String? = null,
    onAction: (() -> Unit)? = null,
) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 22.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(icon, color = ElectricBlue, fontSize = 34.sp)
        Spacer(Modifier.height(10.dp))
        Text(title, color = IceWhite, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(6.dp))
        Text(subtitle, color = SecondaryText, fontSize = 12.sp, lineHeight = 17.sp)
        if (action != null && onAction != null) {
            Spacer(Modifier.height(16.dp))
            PrimaryButton(action, false, onAction)
        }
    }
}

@Composable
private fun BackHeader(title: String, onBack: () -> Unit, action: String? = null, onAction: (() -> Unit)? = null) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = onBack) { Text("‹", color = IceWhite, fontSize = 26.sp) }
        Text(title, color = IceWhite, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        if (action != null && onAction != null) TextButton(onClick = onAction) { Text(action, color = ElectricBlue) }
    }
}

@Composable
private fun ProfileFact(label: String, value: String) {
    Row(Modifier.fillMaxWidth().padding(vertical = 7.dp)) {
        Text(label, color = SecondaryText, modifier = Modifier.weight(1f), fontSize = 13.sp)
        Text(value, color = IceWhite, fontSize = 13.sp)
    }
}

@Composable
private fun SettingRow(title: String, detail: String, icon: String, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(icon, color = ElectricBlue, fontSize = 17.sp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, color = IceWhite, fontSize = 14.sp, fontWeight = FontWeight.Medium)
            Text(detail, color = SecondaryText, fontSize = 10.sp)
        }
        Text("›", color = SecondaryText)
    }
}

@Composable
private fun NuvoraField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    password: Boolean = false,
    keyboardType: KeyboardType = if (password) KeyboardType.Password else KeyboardType.Text,
    leading: String? = null,
    modifier: Modifier = Modifier,
    singleLine: Boolean = true,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        leadingIcon = leading?.let { { Text(it, color = SecondaryText) } },
        modifier = modifier.fillMaxWidth(),
        singleLine = singleLine,
        maxLines = if (singleLine) 1 else 5,
        visualTransformation = if (password) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
        shape = RoundedCornerShape(14.dp),
        colors = fieldColors(),
    )
}

@Composable
private fun fieldColors() = OutlinedTextFieldDefaults.colors(
    focusedTextColor = IceWhite,
    unfocusedTextColor = IceWhite,
    focusedBorderColor = ElectricBlue,
    unfocusedBorderColor = Color(0xFF334267),
    focusedLabelColor = ElectricBlue,
    unfocusedLabelColor = SecondaryText,
    cursorColor = ElectricBlue,
    focusedContainerColor = PanelLight.copy(alpha = 0.65f),
    unfocusedContainerColor = PanelLight.copy(alpha = 0.4f),
)

@Composable
private fun PrimaryButton(text: String, busy: Boolean, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = !busy,
        modifier = Modifier.fillMaxWidth().height(50.dp),
        shape = RoundedCornerShape(15.dp),
        colors = ButtonDefaults.buttonColors(containerColor = ElectricViolet),
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(19.dp), color = IceWhite, strokeWidth = 2.dp)
        else Text(text, color = IceWhite, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun SecondaryButton(text: String, busy: Boolean, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = !busy,
        modifier = Modifier.fillMaxWidth().height(46.dp),
        shape = RoundedCornerShape(14.dp),
        colors = ButtonDefaults.buttonColors(containerColor = PanelLight),
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(18.dp), color = IceWhite, strokeWidth = 2.dp)
        else Text(text, color = IceWhite, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun GlassCard(content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth()
            .background(Panel.copy(alpha = 0.94f), RoundedCornerShape(21.dp))
            .padding(17.dp),
        content = content,
    )
}

@Composable
private fun Feedback(state: AppState) {
    state.error?.let {
        Spacer(Modifier.height(8.dp))
        Text(it, color = ErrorRed, fontSize = 12.sp, lineHeight = 17.sp)
    }
    state.notice?.let {
        Spacer(Modifier.height(6.dp))
        Text(it, color = OnlineGreen, fontSize = 11.sp, lineHeight = 15.sp)
    }
}

@Composable
private fun BrandMark(large: Boolean = false) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier.size(if (large) 72.dp else 42.dp)
                .background(Brush.linearGradient(listOf(ElectricBlue, ElectricViolet)), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text("∞", color = IceWhite, fontSize = if (large) 48.sp else 28.sp, fontWeight = FontWeight.Light)
        }
        Spacer(Modifier.width(12.dp))
        Column {
            Text("NUVORA", color = IceWhite, fontWeight = FontWeight.Bold, fontSize = if (large) 24.sp else 17.sp, letterSpacing = 2.6.sp)
            if (large) Text("Beyond messages. Beyond distance.", color = SecondaryText, fontSize = 10.sp)
        }
    }
}

@Composable
private fun PageBackground(content: @Composable androidx.compose.foundation.layout.BoxScope.() -> Unit) {
    Box(
        Modifier.fillMaxSize().background(
            Brush.verticalGradient(listOf(Midnight, Color(0xFF101A3D), Midnight)),
        ),
        content = content,
    )
}

private fun readImage(context: Context, uri: Uri): Pair<String, String> {
    val mediaType = context.contentResolver.getType(uri) ?: "image/png"
    require(mediaType in setOf("image/jpeg", "image/png", "image/webp")) {
        "Choose a JPEG, PNG, or WebP image."
    }
    val bytes = context.contentResolver.openInputStream(uri)?.use { input ->
        val result = input.readBytes()
        require(result.size <= 2 * 1024 * 1024) { "Group photos must be 2 MB or smaller." }
        result
    } ?: error("Could not read the selected image.")
    return mediaType to Base64.encodeToString(bytes, Base64.NO_WRAP)
}

private fun messageTime(timestamp: Long): String =
    java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date(timestamp))
