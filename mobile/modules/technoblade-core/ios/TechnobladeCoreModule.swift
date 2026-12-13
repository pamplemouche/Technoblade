import ExpoModulesCore
import Facade

public class TechnobladeCoreModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TechnobladeCore")

    Function("coreVersion") { () -> String in
      FacadeVersion()
    }

    AsyncFunction("connectRealm") { (refreshToken: String, realmId: Int) -> String in
      FacadeConnectRealm(refreshToken, realmId)
    }

    Function("disconnect") {
      FacadeDisconnect()
    }
  }
}
