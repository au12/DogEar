package io.github.au12.dogear

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import io.github.au12.dogear.data.Api
import io.github.au12.dogear.data.CookieStore
import io.github.au12.dogear.data.Db
import io.github.au12.dogear.data.Prefs
import io.github.au12.dogear.data.Repo

class DogEarApp : Application() {
    lateinit var prefs: Prefs
        private set
    lateinit var repo: Repo
        private set

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        val api = Api(this, CookieStore(this))
        repo = Repo(this, prefs, Db(this), api)
        repo.start()

        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) = repo.setForeground(true)
            override fun onStop(owner: LifecycleOwner) = repo.setForeground(false)
        })

        val cm = getSystemService(ConnectivityManager::class.java)
        cm?.registerNetworkCallback(
            NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(),
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) = repo.online()
            },
        )
    }
}
