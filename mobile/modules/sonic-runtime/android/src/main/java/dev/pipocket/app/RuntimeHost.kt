package dev.pipocket.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import dev.pipocket.runtime.R
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.BufferedWriter
import java.io.DataInputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStreamWriter
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.SecureRandom
import java.util.concurrent.Executors

/**
 * Port of android/src/Pocket.java for the bundled runtime. Owns the Node process
 * and its authenticated socket independently of React, which can be torn down and
 * recreated while a task keeps running. State below is confined to the main thread
 * unless marked volatile.
 */
internal object RuntimeHost {
  interface Client {
    fun onLine(line: String)
    fun onProviderLine(line: String)
  }

  const val ONGOING_ID = 1
  private const val RESULT_ID = 2
  private const val APPROVAL_ID = 3
  private const val START_TIMEOUT_MS = 15_000L

  private val main = Handler(Looper.getMainLooper())
  private val writes = Executors.newSingleThreadExecutor()

  @Volatile private var link: Link? = null
  @Volatile private var ready = false
  private lateinit var app: Context
  private var client: Client? = null
  private var visible = true
  private var signingIn = false
  private var connected: String? = null
  private var openThread: String? = null

  // Session -> waiting for approval. Presence keeps the service alive.
  private val runs = LinkedHashMap<String, Boolean>()
  // Outcomes and subagents that arrived while React was detached.
  private val results = LinkedHashMap<String, String>()
  private val newThreads = LinkedHashMap<String, JSONObject>()

  val needsService get() = runs.isNotEmpty() || signingIn
  private val notifications get() = app.getSystemService(NotificationManager::class.java)

  // region Calls from JavaScript

  fun connect(context: Context, owner: Client) = onMain {
    prepare(context)
    client = owner
    val greeting = connected
    when {
      link == null -> start()
      greeting != null -> try {
        val event = JSONObject(greeting)
        openThread?.let { event.put("live", JSONObject(it)) }
        owner.onLine(withInbox(event))
      } catch (_: JSONException) {
        offline("Could not restore the connection.")
      }
      // Otherwise the runtime is still starting and will report to the new client.
    }
  }

  fun restart(context: Context, owner: Client) = onMain {
    prepare(context)
    if (runs.isNotEmpty()) return@onMain
    stopLink()
    client = owner
    start()
  }

  fun detach(owner: Client) = onMain {
    if (client !== owner) return@onMain
    client = null
    // Keep the runtime only while it has work that outlives the UI.
    if (!needsService) offline("")
  }

  fun setVisible(yes: Boolean) = onMain {
    visible = yes
    if (!::app.isInitialized) return@onMain
    if (yes) {
      notifications.cancel(RESULT_ID)
      notifications.cancel(APPROVAL_ID)
    } else if (runs.containsValue(true)) approvalAlert()
  }

  fun setSigningIn(active: Boolean) = onMain {
    if (signingIn == active || !::app.isInitialized) return@onMain
    signingIn = active
    if (active) startService() else if (!needsService) stopService()
  }

  fun send(line: String) = onMain {
    val target = link ?: return@onMain
    if (line.contains('\n') || line.contains('\r')) return@onMain
    try {
      val request = JSONObject(line)
      when (request.getString("type")) {
        "open" -> openThread = line
        "prompt" -> begin(request.getString("session"))
        "decision", "abort" -> {
          val session = request.getString("session")
          if (runs.containsKey(session)) runs[session] = false
          if (!runs.containsValue(true)) notifications.cancel(APPROVAL_ID)
        }
      }
    } catch (_: JSONException) {
      return@onMain
    }
    writes.execute { target.write(line) }
  }

  fun providerRequest(line: String) = onMain {
    val target = link
    if (target == null || !ready) {
      client?.onProviderLine(JSONObject().put("action", "error").put("reason", "startup").toString())
      return@onMain
    }
    writes.execute {
      try {
        val request = JSONObject(line)
        // Only the runtime link may acknowledge an encrypted write.
        if (request.optString("action") == "saved") return@execute
        if (request.optString("action") == "login" && request.optString("provider") == "openai") {
          request.put("deviceId", ProviderKeys.deviceId(app))
        }
        target.control(request)
      } catch (_: IOException) {
        target.fail("Provider connection lost. Please reconnect.")
      } catch (_: JSONException) {
        target.fail("Provider connection lost. Please reconnect.")
      }
    }
  }

  // endregion

  // region Lifecycle and notifications (main thread)

  private fun onMain(work: () -> Unit) {
    main.post(work)
  }

  private fun prepare(context: Context) {
    if (::app.isInitialized) return
    app = context.applicationContext
    notifications.createNotificationChannel(NotificationChannel("tasks", "Agent activity", NotificationManager.IMPORTANCE_LOW))
    notifications.createNotificationChannel(NotificationChannel("alerts", "Results and approvals", NotificationManager.IMPORTANCE_DEFAULT))
  }

  private fun start() {
    val next = Link()
    link = next
    Thread(next, "Sonic link").start()
  }

  private fun stopLink() {
    val old = link
    link = null
    ready = false
    connected = null
    openThread = null
    old?.close()
  }

  private fun offline(reason: String) {
    stopLink()
    if (runs.isNotEmpty()) {
      runs.clear()
      notifications.cancel(APPROVAL_ID)
      if (reason.isNotEmpty()) alert(RESULT_ID, "Connection lost", reason)
    }
    signingIn = false
    stopService()
    client?.onLine(JSONObject().put("kind", "offline").put("error", reason).toString())
  }

  fun ongoingNotification(context: Context): Notification =
    if (runs.isEmpty() && signingIn) notification(context, "Waiting for sign-in", "Return to Sonic to finish or cancel.", true)
    else notification(context, "Sonic is working", "Tap to view activity or steer the task.", true)

  private fun notification(context: Context, title: String, message: String, ongoing: Boolean): Notification {
    val builder = Notification.Builder(context, if (ongoing) "tasks" else "alerts")
      .setSmallIcon(R.drawable.sonic_notify)
      .setContentTitle(title)
      .setContentText(message)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setOngoing(ongoing)
      .setAutoCancel(!ongoing)
    context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      builder.setContentIntent(PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }
    return builder.build()
  }

  private fun alert(id: Int, title: String, message: String) {
    if (client != null && visible) return
    if (notifications.areNotificationsEnabled()) notifications.notify(id, notification(app, title, message, false))
  }

  private fun approvalAlert() = alert(APPROVAL_ID, "Approval needed", "Open Sonic to review the command.")

  private fun startService() {
    try {
      app.startForegroundService(Intent(app, TaskService::class.java))
    } catch (_: RuntimeException) {
      // Android can restrict service starts while the app is in the background.
    }
  }

  private fun stopService() {
    app.stopService(Intent(app, TaskService::class.java))
  }

  private fun begin(session: String) {
    val first = !needsService
    if (!runs.containsKey(session)) runs[session] = false
    if (first) startService()
  }

  private fun end(session: String, failed: Boolean, stopped: Boolean) {
    if (runs.remove(session) == null) return
    if (!needsService) stopService()
    if (!runs.containsValue(true)) notifications.cancel(APPROVAL_ID)
    if (stopped) return
    if (client == null) results[session] = if (failed) "Failed" else "Finished"
    alert(
      RESULT_ID,
      if (failed) "Task failed" else "Task complete",
      if (failed) "Open Sonic to review the error." else "Your reply is ready in Sonic."
    )
  }

  private fun withInbox(event: JSONObject): String {
    event.put("runs", JSONObject(runs as Map<*, *>))
    event.put("results", JSONObject(results as Map<*, *>))
    event.put("subagents", JSONArray(newThreads.values))
    results.clear()
    newThreads.clear()
    return event.toString()
  }

  private fun receive(line: String) {
    var out = line
    try {
      val event = JSONObject(line)
      val session = event.optString("session")
      when (event.optString("kind")) {
        "connected" -> {
          connected = line
          ready = true
          if (client != null) out = withInbox(event)
        }
        "subagent" -> {
          val child = event.getJSONObject("thread")
          val id = child.getString("session")
          if (client == null) newThreads[id] = child
          if (event.optBoolean("busy")) begin(id)
        }
        "ready" -> if (event.optBoolean("busy")) begin(session)
        "approval" -> {
          if (runs.containsKey(session)) runs[session] = true
          approvalAlert()
        }
        "closed" -> end(session, failed = true, stopped = false)
        "error" -> if (event.optString("command") == "prompt") end(session, failed = true, stopped = false)
        "idle" -> end(session, event.optBoolean("failed"), event.optBoolean("aborted"))
      }
    } catch (_: JSONException) {
      offline("Invalid bridge response.")
      return
    }
    val target = client
    if (target != null) target.onLine(out) else if (!needsService) offline("")
  }

  // endregion

  /** One ephemeral loopback listener, closed immediately on mutual authentication. */
  private class Link : Runnable {
    @Volatile private var listener: ServerSocket? = null
    @Volatile private var socket: Socket? = null
    @Volatile private var writer: BufferedWriter? = null
    @Volatile private var child: Process? = null

    private val current get() = link === this

    fun fail(message: String) {
      main.post { if (current) offline(message) }
    }

    fun close() {
      try { listener?.close() } catch (_: IOException) {}
      try { socket?.close() } catch (_: IOException) {}
      // Give the bridge time to close its SQLite writers on socket EOF.
      child?.let { local ->
        main.postDelayed({ if (local.isAlive) local.destroyForcibly() }, 3000)
      }
    }

    fun write(line: String) {
      val out = writer
      if (!current || out == null) return
      try {
        out.write(line + "\n")
        out.flush()
      } catch (_: IOException) {
        fail("Sonic stopped. Try again to resume.")
      }
    }

    @Synchronized
    fun control(message: JSONObject) {
      val stream = child?.outputStream ?: throw IOException("Runtime unavailable")
      stream.write((message.toString() + "\n").toByteArray())
      stream.flush()
    }

    private fun secret(): String {
      val bytes = ByteArray(32)
      SecureRandom().nextBytes(bytes)
      return bytes.joinToString("") { "%02x".format(it.toInt() and 255) }
    }

    private fun launch(port: Int, program: String, proof: String) {
      val id = ByteArray(64)
      val runtime = try {
        app.assets.open("runtime.id").use { DataInputStream(it).readFully(id) }
        app.assets.open("runtime.zip").use {
          EmbeddedRuntime.install(app.codeCacheDir, File(app.applicationInfo.nativeLibraryDir), String(id, Charsets.US_ASCII), it)
        }
      } catch (_: FileNotFoundException) {
        throw IOException("this build does not include the bundled tools. Run `npm run runtime` with a Sonic.apk and rebuild.")
      }
      if (!current) return
      val accounts = ProviderKeys.payload(app)
      val process = EmbeddedRuntime.process(runtime, File(app.filesDir, "home"), File(app.cacheDir, "tmp"), program, port)
        .redirectError(File("/dev/null"))
        .start()
      child = process
      if (!current) {
        process.destroyForcibly()
        return
      }
      process.outputStream.write("$proof $accounts\n".toByteArray(Charsets.US_ASCII))
      process.outputStream.flush()
      Thread({ providerEvents(process) }, "Provider events").start()
      Thread({
        val status = process.waitFor()
        fail("The local runtime exited ($status). Try again to resume.")
      }, "Sonic runtime").start()
    }

    private fun providerEvents(process: Process) {
      try {
        process.inputStream.bufferedReader().use { reader ->
          while (current) {
            val line = reader.readLine() ?: break
            if (!line.startsWith("{\"action\":")) continue
            val event = JSONObject(line)
            if (event.getString("action") == "store") {
              // Handled here so credentials never reach JavaScript.
              val ok = ProviderKeys.save(app, event.getString("payload"))
              control(JSONObject().put("action", "saved").put("id", event.getString("id")).put("ok", ok))
            } else main.post { if (current) client?.onProviderLine(line) }
          }
        }
      } catch (_: IOException) {
        fail("Provider connection lost. Please reconnect.")
      } catch (_: JSONException) {
        fail("Provider connection lost. Please reconnect.")
      }
    }

    private fun accept(server: ServerSocket, hello: String): InputStream {
      val end = SystemClock.elapsedRealtime() + START_TIMEOUT_MS
      while (current) {
        val left = (end - SystemClock.elapsedRealtime()).toInt()
        if (left <= 0) throw SocketTimeoutException()
        server.soTimeout = left
        val candidate = server.accept()
        socket = candidate
        candidate.soTimeout = 1500
        val proof = ByteArray(65)
        val valid = try {
          DataInputStream(candidate.getInputStream()).readFully(proof)
          String(proof, Charsets.US_ASCII) == hello + "\n"
        } catch (_: IOException) {
          false
        }
        if (!valid) {
          candidate.close()
          continue
        }
        server.close()
        candidate.soTimeout = 0
        candidate.tcpNoDelay = true
        return candidate.getInputStream()
      }
      throw IOException("Cancelled")
    }

    override fun run() {
      try {
        val hello = secret()
        val reply = secret()
        val program = app.assets.open("bridge.js").bufferedReader().use { it.readText() }
        val server = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
        listener = server
        launch(server.localPort, program, "$hello $reply")
        val input = accept(server, hello)
        val out = BufferedWriter(OutputStreamWriter(socket!!.getOutputStream(), Charsets.UTF_8))
        out.write(reply + "\n")
        out.flush()
        writer = out
        val reader = input.bufferedReader()
        while (current) {
          val line = reader.readLine() ?: break
          main.post { if (current) receive(line) }
        }
        fail("Sonic stopped. Try again to resume.")
      } catch (_: SocketTimeoutException) {
        fail("Sonic took too long to start. Try again.")
      } catch (error: IOException) {
        fail("Sonic runtime: ${error.message}")
      } catch (error: RuntimeException) {
        fail("Sonic runtime: ${error.message}")
      } finally {
        close()
      }
    }
  }
}
