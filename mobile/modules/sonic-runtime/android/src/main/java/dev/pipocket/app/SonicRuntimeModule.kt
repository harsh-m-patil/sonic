package dev.pipocket.app

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SonicRuntimeModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  private val client = object : RuntimeHost.Client {
    override fun onLine(line: String) = sendEvent("onMessage", mapOf("line" to line))
    override fun onProviderLine(line: String) = sendEvent("onProvider", mapOf("line" to line))
  }

  override fun definition() = ModuleDefinition {
    Name("SonicRuntime")
    Events("onMessage", "onProvider")

    // Credentials never cross this boundary: only the active provider's id does.
    Function("provider") { ProviderKeys.provider(context) }
    Function("connect") { RuntimeHost.connect(context, client) }
    Function("restart") { RuntimeHost.restart(context, client) }
    Function("send") { line: String -> RuntimeHost.send(line) }
    Function("providerRequest") { line: String -> RuntimeHost.providerRequest(line) }
    Function("signingIn") { active: Boolean -> RuntimeHost.setSigningIn(active) }
    AsyncFunction("resetAccounts") { ProviderKeys.clear(context) }

    OnActivityEntersForeground { RuntimeHost.setVisible(true) }
    OnActivityEntersBackground { RuntimeHost.setVisible(false) }
    OnDestroy { RuntimeHost.detach(client) }
  }
}
