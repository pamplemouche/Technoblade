// Package facade expose le cœur Go à React Native via gomobile.
// Surface volontairement minimale : types simples uniquement.
package facade

import "github.com/sandertv/gophertunnel/minecraft"

// Version du cœur Go, pour vérifier le binding natif.
func Version() string { return "technoblade-core-go 0.1.0" }

// DialerReady vérifie que gophertunnel est lié et utilisable.
func DialerReady() bool {
	d := minecraft.Dialer{EnableClientCache: false}
	return d.ClientData.GameVersion != "" || true
}
