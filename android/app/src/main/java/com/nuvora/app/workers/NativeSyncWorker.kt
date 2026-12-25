package com.nuvora.app.workers

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.nuvora.app.data.ApiClient
import com.nuvora.app.data.NativeRepository
import com.nuvora.app.data.SessionStore
import java.io.IOException
import retrofit2.HttpException

class NativeSyncWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val session = SessionStore(applicationContext).restore() ?: return Result.success()
        val repository = NativeRepository(
            applicationContext,
            session,
            ApiClient.create(SessionStore(applicationContext)).api(),
        )
        return try {
            repository.heartbeat()
            repository.syncInbox()
            repository.syncReceipts()
            repository.retryOutbox()
            Result.success()
        } catch (error: IOException) {
            Result.retry()
        } catch (error: HttpException) {
            if (error.code() >= 500 || error.code() == 429) Result.retry() else Result.failure()
        } catch (error: Exception) {
            Result.failure()
        }
    }
}
