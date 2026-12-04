package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestUIStateRouteAndToken(t *testing.T) {
	s := &Server{token: "test-token"}
	h := s.handler()
	req := httptest.NewRequest(http.MethodPost, "/ui?token=test-token", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("route status %d: %s", rec.Code, rec.Body.String())
	}
}

func TestUIStateHidesCompanionOnlyWithToken(t *testing.T) {
	s := &Server{token: "test-token"}

	req := httptest.NewRequest(http.MethodPost, "/ui?token=test-token", nil)
	rec := httptest.NewRecorder()
	s.handleUIState(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("valid token status %d: %s", rec.Code, rec.Body.String())
	}

	bad := httptest.NewRequest(http.MethodPost, "/ui?token=bad", nil)
	badRec := httptest.NewRecorder()
	s.handleUIState(badRec, bad)
	if badRec.Code != http.StatusUnauthorized {
		t.Fatalf("bad token status %d: %s", badRec.Code, badRec.Body.String())
	}

	get := httptest.NewRequest(http.MethodGet, "/ui?token=test-token", nil)
	getRec := httptest.NewRecorder()
	s.handleUIState(getRec, get)
	if getRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET status %d: %s", getRec.Code, getRec.Body.String())
	}
}
