import ExpoModulesCore
import Facade

public class TechnobladeCoreModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TechnobladeCore")

    Function("coreVersion") { () -> String in
      FacadeVersion()
    }

    AsyncFunction("startLogin") { () -> String in
      FacadeStartLogin()
    }

    AsyncFunction("connectRealmOwn") { (realmId: Int) -> String in
      FacadeConnectRealmOwn(realmId)
    }

    AsyncFunction("connectRealm") { (refreshToken: String, realmId: Int) -> String in
      FacadeConnectRealm(refreshToken, realmId)
    }

    Function("disconnect") {
      FacadeDisconnect()
    }
  }
}
