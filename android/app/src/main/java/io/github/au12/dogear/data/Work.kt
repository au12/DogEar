package io.github.au12.dogear.data

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.github.au12.dogear.DogEarApp
import java.util.concurrent.TimeUnit

/**
 * Syncing while the app isn't on screen: every so often (to keep notes on the phone fresh),
 * and as soon as there's a connection after something was changed offline.
 */
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val repo = (applicationContext as DogEarApp).repo
        if (repo.stage.value != Stage.READY) return Result.success()
        repo.syncOnce()
        repo.fileSync(wait = true)
        return if (repo.sync.value.reachable && repo.sync.value.pending == 0) Result.success() else if (repo.sync.value.reachable) Result.success() else Result.retry()
    }
}

private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

fun scheduleWork(context: Context) {
    val req = PeriodicWorkRequestBuilder<SyncWorker>(30, TimeUnit.MINUTES).setConstraints(online).build()
    WorkManager.getInstance(context).enqueueUniquePeriodicWork("dogear-sync", ExistingPeriodicWorkPolicy.KEEP, req)
}

fun enqueueSync(context: Context) {
    val req = OneTimeWorkRequestBuilder<SyncWorker>()
        .setConstraints(online)
        .setInitialDelay(3, TimeUnit.SECONDS)
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
        .build()
    WorkManager.getInstance(context).enqueueUniqueWork("dogear-sync-now", ExistingWorkPolicy.REPLACE, req)
}

/** Finishes bringing pictures and files onto the phone after the app leaves the screen. */
fun enqueueFiles(context: Context) {
    val req = OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(online).build()
    WorkManager.getInstance(context).enqueueUniqueWork("dogear-files", ExistingWorkPolicy.KEEP, req)
}

fun cancelWork(context: Context) {
    WorkManager.getInstance(context).cancelUniqueWork("dogear-sync")
    WorkManager.getInstance(context).cancelUniqueWork("dogear-sync-now")
    WorkManager.getInstance(context).cancelUniqueWork("dogear-files")
}
