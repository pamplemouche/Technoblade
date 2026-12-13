// Package facade expose le cœur Go à React Native via gomobile.
// Surface volontairement minimale : types simples uniquement.
package facade

import (
	"context"
	"fmt"
	"time"

	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/auth"
	"github.com/sandertv/gophertunnel/minecraft/realms"
	"golang.org/x/oauth2"
)

// Version du cœur Go, pour vérifier le binding natif.
func Version() string { return "technoblade-core-go 0.1.0" }

var conn *minecraft.Conn

// ConnectRealm rejoint un Realm avec le refresh token Microsoft de
// l'utilisateur et retourne un journal d'état lisible.
func ConnectRealm(refreshToken string, realmID int) string {
	conf := auth.AndroidConfig
	conf.ClientID = "00000000402b5328" // client Live Connect de l'app, émetteur du refresh token
	src := conf.RefreshTokenSource(&oauth2.Token{RefreshToken: refreshToken})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	client := realms.NewClient(src, nil)
	addr, err := client.RealmAddress(ctx, realmID)
	if err != nil {
		return fmt.Sprintf("erreur adresse Realm : %v", err)
	}
	network := "raknet"
	if addr.NetworkProtocol != realms.NetworkProtocolDefault {
		network = "nethernet"
	}
	dialer := minecraft.Dialer{TokenSource: src, EnableClientCache: false}
	c, err := dialer.DialContext(ctx, network, addr.Address)
	if err != nil {
		return fmt.Sprintf("erreur connexion %s : %v", network, err)
	}
	conn = c
	if err := c.DoSpawnContext(ctx); err != nil {
		return fmt.Sprintf("connecté mais spawn échoué : %v", err)
	}
	return fmt.Sprintf("en jeu · packs=%d · entité=%d", len(c.ResourcePacks()), c.GameData().EntityRuntimeID)
}

// Disconnect ferme la session en cours.
func Disconnect() {
	if conn != nil {
		_ = conn.Close()
		conn = nil
	}
}
