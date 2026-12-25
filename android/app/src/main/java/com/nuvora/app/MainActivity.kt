package com.nuvora.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.nuvora.app.data.ApiClient
import com.nuvora.app.data.AuthRepository
import com.nuvora.app.data.Conversation
import com.nuvora.app.data.SessionStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import retrofit2.HttpException

private val Midnight = Color(0xFF080D23)
private val ElectricBlue = Color(0xFF2563EB)
private val ElectricViolet = Color(0xFF7547F5)
private val IceWhite = Color(0xFFEAF0FF)
private val SecondaryText = Color(0xFFA6B5D8)
private val Panel = Color(0xFF111A35)

class MainActivity : ComponentActivity() {
    private val accountViewModel: AccountViewModel by viewModels {
        AccountViewModel.Factory(ApiClient.create(SessionStore(applicationContext)))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = android.graphics.Color.rgb(8, 13, 35)
        window.navigationBarColor = android.graphics.Color.rgb(8, 13, 35)
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize(), color = Midnight) {
                    NuvoraApp(accountViewModel)
                }
            }
        }
    }
}

data class AccountState(
    val loading: Boolean = true,
    val busy: Boolean = false,
    val token: String? = null,
    val nickname: String = "",
    val error: String? = null,
    val conversations: List<Conversation> = emptyList(),
    val connection: String = "Connecting",
)

class AccountViewModel(private val repository: AuthRepository) : ViewModel() {
    private val mutableState = MutableStateFlow(AccountState())
    val state: StateFlow<AccountState> = mutableState.asStateFlow()

    init {
        viewModelScope.launch {
            try {
                val session = repository.restoreSession()
                mutableState.value = AccountState(
                    loading = false,
                    token = session?.token,
                    nickname = session?.nickname.orEmpty(),
                    connection = if (session == null) "Not signed in" else "Syncing",
                )
                if (session != null) refreshConversations(session.token)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                mutableState.value = AccountState(
                    loading = false,
                    connection = "Signed out",
                    error = error.message ?: "Could not restore the saved session.",
                )
            }
        }
    }

    fun signIn(username: String, password: String) = authenticate {
        repository.login(username, password)
    }

    fun register(username: String, nickname: String, password: String) = authenticate {
        repository.register(username, nickname, password)
    }

    fun refresh() {
        val token = mutableState.value.token ?: return
        viewModelScope.launch { refreshConversations(token) }
    }

    fun logout() {
        viewModelScope.launch {
            repository.logout()
            mutableState.value = AccountState(loading = false, connection = "Signed out")
        }
    }

    private fun authenticate(request: suspend () -> com.nuvora.app.data.Account) {
        viewModelScope.launch {
            mutableState.value = mutableState.value.copy(busy = true, error = null)
            try {
                val account = request()
                mutableState.value = AccountState(
                    loading = false,
                    token = account.token,
                    nickname = account.nickname,
                    connection = "Syncing",
                )
                refreshConversations(account.token)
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
    }

    private suspend fun refreshConversations(token: String) {
        try {
            val conversations = repository.conversations(token)
            mutableState.value = mutableState.value.copy(
                loading = false,
                busy = false,
                conversations = conversations,
                connection = "Connected",
                error = null,
            )
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            if (error is HttpException && error.code() in listOf(401, 403)) {
                repository.logout()
                mutableState.value = mutableState.value.copy(
                    loading = false,
                    busy = false,
                    token = null,
                    connection = "Signed out",
                    error = "Your session has expired or is no longer active. Sign in again.",
                )
                return
            }
            mutableState.value = mutableState.value.copy(
                loading = false,
                busy = false,
                connection = "Offline",
                error = readableError(error),
            )
        }
    }

    private fun readableError(error: Throwable): String =
        if (error is HttpException) {
            when (error.code()) {
                400, 401, 403, 409, 429 -> "The server rejected the request (${error.code()}). Check your details and try again."
                else -> "The server is unavailable (${error.code()}). Try again shortly."
            }
        } else {
            error.message ?: "Could not complete the request."
        }

    class Factory(private val repository: AuthRepository) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            require(modelClass.isAssignableFrom(AccountViewModel::class.java))
            return AccountViewModel(repository) as T
        }
    }
}

@Composable
private fun NuvoraApp(viewModel: AccountViewModel) {
    val state by viewModel.state.collectAsState()
    val nav = rememberNavController()

    androidx.compose.runtime.LaunchedEffect(state.loading, state.token) {
        if (!state.loading) {
            nav.navigate(if (state.token == null) "login" else "home") {
                popUpTo(nav.graph.id) { inclusive = true }
                launchSingleTop = true
            }
        }
    }

    if (state.loading) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = ElectricBlue)
        }
        return
    }

    NavHost(navController = nav, startDestination = if (state.token == null) "login" else "home") {
        composable("login") {
            LoginScreen(
                state = state,
                onLogin = viewModel::signIn,
                onRegister = { nav.navigate("register") },
            )
        }
        composable("register") {
            RegisterScreen(
                state = state,
                onRegister = viewModel::register,
                onLogin = { nav.popBackStack() },
            )
        }
        composable("home") {
            HomeScreen(
                state = state,
                onRefresh = viewModel::refresh,
                onLogout = viewModel::logout,
            )
        }
    }
}

@Composable
private fun LoginScreen(
    state: AccountState,
    onLogin: (String, String) -> Unit,
    onRegister: () -> Unit,
) {
    var username by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf("") }
    var password by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf("") }
    AuthScaffold(
        eyebrow = "YOUR WORLD, IN SYNC",
        title = "Beyond messages.\nBeyond distance.",
        subtitle = "Sign in to continue your conversations.",
        state = state,
    ) {
        NuvoraField(username, { username = it }, "Username")
        Spacer(Modifier.height(12.dp))
        NuvoraField(password, { password = it }, "Password", password = true)
        Spacer(Modifier.height(22.dp))
        PrimaryButton("Sign in", state.busy) { onLogin(username.trim(), password) }
        TextButton(onClick = onRegister, modifier = Modifier.align(Alignment.CenterHorizontally)) {
            Text("Create an account", color = SecondaryText)
        }
    }
}

@Composable
private fun RegisterScreen(
    state: AccountState,
    onRegister: (String, String, String) -> Unit,
    onLogin: () -> Unit,
) {
    var nickname by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf("") }
    var username by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf("") }
    var password by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf("") }
    AuthScaffold(
        eyebrow = "JOIN NUVORA",
        title = "Make distance\nfeel smaller.",
        subtitle = "Create your NUVORA account.",
        state = state,
    ) {
        NuvoraField(nickname, { nickname = it }, "Display name")
        Spacer(Modifier.height(10.dp))
        NuvoraField(username, { username = it }, "Username")
        Spacer(Modifier.height(10.dp))
        NuvoraField(password, { password = it }, "Password", password = true)
        Spacer(Modifier.height(16.dp))
        Text(
            "Password must be 12–128 characters and include a letter and a number. " +
                "By continuing, you accept the service terms, privacy policy, and community guidelines.",
            color = SecondaryText,
            fontSize = 12.sp,
            lineHeight = 17.sp,
        )
        Spacer(Modifier.height(16.dp))
        PrimaryButton("Create account", state.busy) {
            onRegister(username.trim(), nickname.trim(), password)
        }
        TextButton(onClick = onLogin, modifier = Modifier.align(Alignment.CenterHorizontally)) {
            Text("I already have an account", color = SecondaryText)
        }
    }
}

@Composable
private fun AuthScaffold(
    eyebrow: String,
    title: String,
    subtitle: String,
    state: AccountState,
    content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit,
) {
    Box(
        Modifier
            .fillMaxSize()
            .background(Brush.verticalGradient(listOf(Midnight, Color(0xFF101A3D), Midnight)))
            .padding(horizontal = 24.dp),
    ) {
        Column(
            modifier = Modifier.align(Alignment.Center).fillMaxWidth(),
            horizontalAlignment = Alignment.Start,
        ) {
            BrandMark()
            Spacer(Modifier.height(26.dp))
            Text(eyebrow, color = ElectricBlue, fontSize = 12.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp)
            Spacer(Modifier.height(12.dp))
            Text(title, color = IceWhite, fontSize = 34.sp, lineHeight = 39.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(10.dp))
            Text(subtitle, color = SecondaryText, fontSize = 15.sp)
            Spacer(Modifier.height(27.dp))
            Column(
                modifier = Modifier.fillMaxWidth()
                    .background(Panel.copy(alpha = 0.88f), RoundedCornerShape(24.dp))
                    .padding(20.dp),
                content = content,
            )
            state.error?.let {
                Spacer(Modifier.height(12.dp))
                Text(it, color = Color(0xFFFF9A9A), fontSize = 13.sp)
            }
        }
    }
}

@Composable
private fun BrandMark() {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            Modifier.size(42.dp).background(
                Brush.linearGradient(listOf(ElectricBlue, ElectricViolet)),
                CircleShape,
            ),
            contentAlignment = Alignment.Center,
        ) {
            Text("N", color = IceWhite, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.width(12.dp))
        Text("NUVORA", color = IceWhite, fontWeight = FontWeight.Bold, fontSize = 18.sp, letterSpacing = 3.sp)
    }
}

@Composable
private fun NuvoraField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    password: Boolean = false,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        modifier = Modifier.fillMaxWidth(),
        singleLine = true,
        visualTransformation = if (password) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        keyboardOptions = if (password) KeyboardOptions(keyboardType = KeyboardType.Password) else KeyboardOptions.Default,
        shape = RoundedCornerShape(14.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedTextColor = IceWhite,
            unfocusedTextColor = IceWhite,
            focusedBorderColor = ElectricBlue,
            unfocusedBorderColor = Color(0xFF334267),
            focusedLabelColor = ElectricBlue,
            unfocusedLabelColor = SecondaryText,
            cursorColor = ElectricBlue,
        ),
    )
}

@Composable
private fun PrimaryButton(text: String, busy: Boolean, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = !busy,
        modifier = Modifier.fillMaxWidth().height(52.dp),
        shape = RoundedCornerShape(15.dp),
        colors = ButtonDefaults.buttonColors(containerColor = ElectricBlue),
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(20.dp), color = IceWhite, strokeWidth = 2.dp)
        else Text(text, color = IceWhite, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun HomeScreen(state: AccountState, onRefresh: () -> Unit, onLogout: () -> Unit) {
    Column(Modifier.fillMaxSize().background(Midnight).padding(top = 20.dp)) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column {
                Text("NUVORA", color = IceWhite, fontWeight = FontWeight.Bold, letterSpacing = 2.sp, fontSize = 18.sp)
                Text("Beyond messages. Beyond distance.", color = SecondaryText, fontSize = 11.sp)
            }
            TextButton(onClick = onLogout) { Text("Sign out", color = SecondaryText) }
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Chats", color = IceWhite, fontSize = 28.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.weight(1f))
            TextButton(onClick = onRefresh) { Text("Sync", color = ElectricBlue) }
        }
        Text(
            "${state.connection} · ${state.nickname}",
            color = if (state.connection == "Connected") Color(0xFF74D9B0) else SecondaryText,
            fontSize = 13.sp,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
        )
        state.error?.let {
            Text(it, color = Color(0xFFFF9A9A), fontSize = 13.sp, modifier = Modifier.padding(20.dp))
        }
        if (state.conversations.isEmpty()) {
            Column(
                Modifier.fillMaxSize().padding(28.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Text("Your conversations will appear here", color = IceWhite, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(8.dp))
                Text("When you connect, NUVORA will sync your chats.", color = SecondaryText, fontSize = 14.sp)
            }
        } else {
            LazyColumn {
                items(state.conversations, key = { it.id }) { chat ->
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            Modifier.size(48.dp).background(
                                Brush.linearGradient(listOf(ElectricBlue, ElectricViolet)),
                                CircleShape,
                            ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(chat.nickname.take(1).uppercase(), color = IceWhite, fontWeight = FontWeight.Bold)
                        }
                        Spacer(Modifier.width(14.dp))
                        Column {
                            Text(chat.nickname, color = IceWhite, fontWeight = FontWeight.SemiBold)
                            Text("Conversation synced", color = SecondaryText, fontSize = 13.sp)
                        }
                    }
                }
            }
        }
    }
}
