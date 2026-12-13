Pod::Spec.new do |s|
  s.name           = 'TechnobladeCore'
  s.version        = '0.1.0'
  s.summary        = 'Cœur Go Technoblade (gophertunnel) pour React Native'
  s.homepage       = 'https://github.com/pamplemouche/Technoblade'
  s.license        = { :type => 'MIT' }
  s.author         = 'Pamplemouche Tech'
  s.source         = { :git => 'https://github.com/pamplemouche/Technoblade.git' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source_files   = '*.swift'
  s.vendored_frameworks = 'Facade.xcframework'
  s.dependency 'ExpoModulesCore'
end
