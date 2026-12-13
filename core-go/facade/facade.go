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
	src := auth.RefreshTokenSource(&oauth2.Token{RefreshToken: refreshToken})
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

type codeWriter struct{ ch chan string }

func (w codeWriter) Write(p []byte) (int, error) {
	select {
	case w.ch <- string(p):
	default:
	}
	return len(p), nil
}

var (
	loginCode = make(chan string, 1)
	loginDone = make(chan string, 1)
	ownSrc    oauth2.TokenSource
)

// StartLogin lance la connexion Microsoft du cœur Go et retourne le code
// d'appareil à saisir ; l'attente se fait en arrière-plan.
func StartLogin() string {
	ownSrc = auth.AndroidConfig.WriterTokenSource(codeWriter{loginCode})
	go func() {
		tok, err := ownSrc.Token()
		if err != nil {
			loginDone <- fmt.Sprintf("erreur connexion : %v", err)
			return
		}
		_ = tok
		loginDone <- "connecté"
	}()
	select {
	case code := <-loginCode:
		return code
	case <-time.After(30 * time.Second):
		return "erreur : code non reçu"
	}
}

// ConnectRealmOwn rejoint le Realm avec la connexion propre du cœur Go,
// après StartLogin et la saisie du code par l'utilisateur.
func ConnectRealmOwn(realmID int) string {
	if ownSrc == nil {
		return "erreur : lance d'abord la connexion du cœur Go"
	}
	if msg := <-loginDone; msg != "connecté" {
		return msg
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	client := realms.NewClient(ownSrc, nil)
	addr, err := client.RealmAddress(ctx, realmID)
	if err != nil {
		return fmt.Sprintf("erreur adresse Realm : %v", err)
	}
	network := "raknet"
	if addr.NetworkProtocol != realms.NetworkProtocolDefault {
		network = "nethernet"
	}
	dialer := minecraft.Dialer{TokenSource: ownSrc, EnableClientCache: false}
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
