package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/md5"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	sklandAPIBase       = "https://zonai.skland.com"
	sklandGrantURL      = "https://as.hypergryph.com/user/oauth2/v2/grant"
	sklandAppCode       = "4ca99fa6b56cc2ba"
	sklandPlatform      = "3"
	sklandVName         = "1.0.0"
	sklandReferer       = "https://www.skland.com/"
	sklandUserAgent     = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36; SKLand/1.52.1"
	arknightsMaxBody    = 4 << 20
	arknightsInputLimit = 16 << 10
)

var (
	sklandHTTPClient = &http.Client{Timeout: 15 * time.Second}
	sklandDeviceID   = arknightsRandomHex(16)
)

type arknightsInput struct {
	Credential string `json:"credential"`
	Role       string `json:"role"`
}

type arknightsCredential struct {
	AccountToken string `json:"accountToken"`
	AccountSnake string `json:"account_token"`
	Cred         string `json:"cred"`
	SignToken    string `json:"signToken"`
	Token        string `json:"token"`
}

type arknightsRole struct {
	UID     string `json:"uid"`
	GameID  string `json:"gameId,omitempty"`
	Name    string `json:"name"`
	Server  string `json:"server"`
	Level   int    `json:"level"`
	Channel string `json:"channel,omitempty"`
}

type arknightsResult struct {
	OK       bool           `json:"ok"`
	Source   string         `json:"source"`
	Role     *arknightsRole `json:"role,omitempty"`
	AP       map[string]any `json:"ap"`
	ServerTS int64          `json:"serverTs"`
	Fetched  int64          `json:"fetchedAt"`
	Note     string         `json:"note,omitempty"`
}

type sklandEnvelope struct {
	Code    int             `json:"code"`
	Status  int             `json:"status"`
	Message string          `json:"message"`
	Msg     string          `json:"msg"`
	Data    json.RawMessage `json:"data"`
}

type sklandBindingApp struct {
	AppCode     string          `json:"appCode"`
	BindingList []sklandBinding `json:"bindingList"`
}

type sklandBinding struct {
	UID             string          `json:"uid"`
	ChannelMasterID json.RawMessage `json:"channelMasterId"`
	ChannelName     string          `json:"channelName"`
	NickName        string          `json:"nickName"`
	IsDefault       bool            `json:"isDefault"`
	IsDelete        bool            `json:"isDelete"`
	Roles           []sklandRole    `json:"roles"`
}

type sklandRole struct {
	ServerID   string `json:"serverId"`
	ServerName string `json:"serverName"`
	RoleID     string `json:"roleId"`
	Nickname   string `json:"nickname"`
	Level      int    `json:"level"`
	IsDefault  bool   `json:"isDefault"`
	IsBanned   bool   `json:"isBanned"`
}

type sklandBindingEnvelope struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		List []sklandBindingApp `json:"list"`
	} `json:"data"`
}

type sklandPlayerEnvelope struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		CurrentTS int64 `json:"currentTs"`
		Status    struct {
			UID   string `json:"uid"`
			Name  string `json:"name"`
			Level int    `json:"level"`
			AP    struct {
				Current              int   `json:"current"`
				Max                  int   `json:"max"`
				LastAPAddTime        int64 `json:"lastApAddTime"`
				CompleteRecoveryTime int64 `json:"completeRecoveryTime"`
			} `json:"ap"`
		} `json:"status"`
	} `json:"data"`
}

// handleArknights 是插件专用的本机代理入口。cred+token 的签名请求
// 浏览器可以直连；这里主要承担 ACCOUNT_TOKEN 换 cred/token，以及
// 在 CORS/WebCrypto 不可用时作为兜底。
func (s *Server) handleArknights(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "GET or POST only"})
		return
	}

	var input arknightsInput
	if r.Method == http.MethodPost {
		defer r.Body.Close()
		if err := json.NewDecoder(io.LimitReader(r.Body, arknightsInputLimit)).Decode(&input); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid JSON"})
			return
		}
	} else {
		input.Credential = r.URL.Query().Get("credential")
		input.Role = r.URL.Query().Get("role")
	}
	if strings.TrimSpace(input.Credential) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "缺少森空岛凭证"})
		return
	}

	result, err := queryArknights(input.Credential, input.Role)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func queryArknights(raw, roleHint string) (*arknightsResult, error) {
	cred, signToken, accountToken, err := resolveArknightsCredential(raw)
	if err != nil {
		return nil, err
	}
	if accountToken != "" {
		cred, signToken, _, err = exchangeArknightsToken(accountToken)
		if err != nil {
			return nil, err
		}
	}
	if cred == "" {
		return nil, errors.New("森空岛凭证为空")
	}
	// 兼容旧版只带 Cred 的 /user/me；如果能用就不强制用户再找 sign token。
	if signToken == "" {
		return queryArknightsLegacy(cred, roleHint)
	}

	role, err := fetchArknightsRole(cred, signToken, roleHint)
	if err != nil {
		return nil, err
	}
	info, err := fetchArknightsInfo(cred, signToken, role.UID)
	if err != nil {
		return nil, err
	}
	if info.Data.Status.Name != "" {
		role.Name = info.Data.Status.Name
	}
	if info.Data.Status.Level > 0 {
		role.Level = info.Data.Status.Level
	}
	serverTS := normalizeUnix(info.Data.CurrentTS)
	if serverTS == 0 {
		serverTS = time.Now().Unix()
	}
	ap := info.Data.Status.AP
	return &arknightsResult{
		OK:     true,
		Source: "skland",
		Role:   role,
		AP: map[string]any{
			"current":              ap.Current,
			"max":                  ap.Max,
			"lastApAddTime":        normalizeUnix(ap.LastAPAddTime),
			"completeRecoveryTime": normalizeUnix(ap.CompleteRecoveryTime),
		},
		ServerTS: serverTS,
		Fetched:  time.Now().Unix(),
	}, nil
}

func resolveArknightsCredential(raw string) (cred, signToken, accountToken string, err error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", "", "", errors.New("森空岛凭证为空")
	}
	if strings.HasPrefix(raw, "{") {
		var payload arknightsCredential
		if err := json.Unmarshal([]byte(raw), &payload); err != nil {
			return "", "", "", errors.New("凭证 JSON 格式无效")
		}
		cred = strings.TrimSpace(payload.Cred)
		signToken = arknightsFirstNonEmpty(payload.SignToken, payload.Token)
		accountToken = arknightsFirstNonEmpty(payload.AccountToken, payload.AccountSnake)
		if cred != "" && signToken != "" {
			return cred, signToken, "", nil
		}
		if cred != "" {
			// 旧接口可以只带 Cred；如果服务端要求签名，下面的错误会提示补 token。
			return cred, "", "", nil
		}
		if accountToken != "" {
			return "", "", accountToken, nil
		}
		return "", "", "", errors.New("凭据 JSON 需要 cred+token 或 accountToken")
	}
	// 直接粘贴一整串时按 ACCOUNT_TOKEN 处理，这是普通用户最容易拿到的值。
	return "", "", raw, nil
}

func exchangeArknightsToken(accountToken string) (cred, signToken, userID string, err error) {
	accountToken = strings.TrimSpace(accountToken)
	if len(accountToken) > 8192 {
		return "", "", "", errors.New("ACCOUNT_TOKEN 过长")
	}
	grantBody := map[string]any{
		"token":   accountToken,
		"appCode": sklandAppCode,
		"type":    0,
	}
	var grant sklandEnvelope
	if err := postSklandJSON(sklandGrantURL, grantBody, nil, &grant); err != nil {
		return "", "", "", fmt.Errorf("鹰角授权失败：%w", err)
	}
	if grant.Status != 0 {
		return "", "", "", fmt.Errorf("鹰角授权失败：%s", arknightsFirstNonEmpty(grant.Msg, grant.Message, "token 可能已失效"))
	}
	var grantData struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(grant.Data, &grantData); err != nil || grantData.Code == "" {
		return "", "", "", errors.New("鹰角授权未返回 code")
	}

	headers := map[string]string{
		"Content-Type": "application/json",
		"User-Agent":   sklandUserAgent,
		"Origin":       "https://www.skland.com",
		"Referer":      sklandReferer,
		"platform":     sklandPlatform,
		"timestamp":    strconv.FormatInt(time.Now().Unix(), 10),
		"dId":          sklandDeviceID,
		"vName":        sklandVName,
	}
	body := map[string]any{"code": grantData.Code, "kind": 1}
	var gen struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			Cred   string `json:"cred"`
			Token  string `json:"token"`
			UserID string `json:"userId"`
		} `json:"data"`
	}
	if err := postSklandJSON(sklandAPIBase+"/web/v1/user/auth/generate_cred_by_code", body, headers, &gen); err != nil {
		return "", "", "", fmt.Errorf("森空岛换证失败：%w", err)
	}
	if gen.Code != 0 {
		return "", "", "", fmt.Errorf("森空岛换证失败：%s", arknightsFirstNonEmpty(gen.Message, "code 无效"))
	}
	if gen.Data.Cred == "" || gen.Data.Token == "" {
		return "", "", "", errors.New("森空岛换证未返回 cred/token")
	}
	return gen.Data.Cred, gen.Data.Token, gen.Data.UserID, nil
}

func fetchArknightsRole(cred, signToken, hint string) (*arknightsRole, error) {
	body, err := sklandGet(cred, signToken, "/api/v1/game/player/binding", nil)
	if err != nil {
		return nil, err
	}
	var env sklandBindingEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return nil, errors.New("森空岛绑定信息不是有效 JSON")
	}
	if env.Code != 0 {
		return nil, fmt.Errorf("读取绑定角色失败：%s", arknightsFirstNonEmpty(env.Message, "凭证可能已失效"))
	}

	hint = strings.ToLower(strings.TrimSpace(hint))
	var fallback *arknightsRole
	for _, app := range env.Data.List {
		if app.AppCode != "arknights" {
			continue
		}
		for _, item := range app.BindingList {
			if item.IsDelete {
				continue
			}
			role := &arknightsRole{
				UID:     item.UID,
				GameID:  rawJSONString(item.ChannelMasterID),
				Name:    item.NickName,
				Server:  item.ChannelName,
				Channel: item.ChannelName,
			}
			if len(item.Roles) > 0 {
				chosen := item.Roles[0]
				for _, r := range item.Roles {
					if r.IsDefault {
						chosen = r
						break
					}
				}
				if chosen.Nickname != "" {
					role.Name = chosen.Nickname
				}
				if chosen.ServerName != "" {
					role.Server = chosen.ServerName
				}
				if chosen.Level > 0 {
					role.Level = chosen.Level
				}
			}
			if hint != "" && roleMatches(*role, item, hint) {
				return role, nil
			}
			if fallback == nil || item.IsDefault {
				fallback = role
			}
		}
	}
	if fallback == nil {
		return nil, errors.New("该森空岛账号下没有找到明日方舟角色")
	}
	return fallback, nil
}

func roleMatches(role arknightsRole, item sklandBinding, hint string) bool {
	if strings.EqualFold(role.UID, hint) || strings.Contains(strings.ToLower(role.Name), hint) || strings.Contains(strings.ToLower(role.Server), hint) {
		return true
	}
	for _, r := range item.Roles {
		if strings.EqualFold(r.RoleID, hint) || strings.Contains(strings.ToLower(r.Nickname), hint) {
			return true
		}
	}
	return false
}

func fetchArknightsInfo(cred, signToken, uid string) (*sklandPlayerEnvelope, error) {
	body, err := sklandGet(cred, signToken, "/api/v1/game/player/info", url.Values{"uid": {uid}})
	if err != nil {
		return nil, err
	}
	var env sklandPlayerEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return nil, errors.New("森空岛玩家信息不是有效 JSON")
	}
	if env.Code != 0 {
		return nil, fmt.Errorf("读取玩家信息失败：%s", arknightsFirstNonEmpty(env.Message, "凭证可能已失效"))
	}
	if env.Data.Status.AP.Max <= 0 && env.Data.Status.AP.Current <= 0 {
		return nil, errors.New("森空岛没有返回理智数据")
	}
	return &env, nil
}

func queryArknightsLegacy(cred, roleHint string) (*arknightsResult, error) {
	req, err := http.NewRequest(http.MethodGet, sklandAPIBase+"/api/v1/user/me", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Cred", cred)
	req.Header.Set("User-Agent", sklandUserAgent)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Referer", sklandReferer)
	body, err := doArknightsRequest(req)
	if err != nil {
		return nil, fmt.Errorf("森空岛只带 cred 查询失败，请改用 JSON {\"cred\":\"...\",\"token\":\"...\"}：%w", err)
	}
	var root map[string]any
	if err := json.Unmarshal(body, &root); err != nil {
		return nil, errors.New("森空岛返回不是有效 JSON")
	}
	if code, ok := numberValue(root["code"]); ok && code != 0 {
		return nil, fmt.Errorf("森空岛返回错误：%s", stringValue(root["message"]))
	}
	data := root
	if nested, ok := root["data"].(map[string]any); ok {
		data = nested
	}
	current, okCurrent := firstNumber(data, "current")
	last, okLast := firstNumber(data, "lastApAddTime")
	if !okCurrent || !okLast {
		return nil, errors.New("旧接口未返回 current/lastApAddTime")
	}
	maxValue, _ := firstNumber(data, "max")
	complete, _ := firstNumber(data, "completeRecoveryTime")
	serverTS, _ := firstNumber(data, "currentTs")
	if serverTS == 0 {
		serverTS = float64(time.Now().Unix())
	}
	role := &arknightsRole{Name: stringValue(data["nickName"]), Server: stringValue(data["channelName"])}
	return &arknightsResult{
		OK:     true,
		Source: "skland-legacy",
		Role:   role,
		AP: map[string]any{
			"current":              int64(current),
			"max":                  int64(maxValue),
			"lastApAddTime":        normalizeUnix(int64(last)),
			"completeRecoveryTime": normalizeUnix(int64(complete)),
		},
		ServerTS: normalizeUnix(int64(serverTS)),
		Fetched:  time.Now().Unix(),
		Note:     "旧接口只返回算术值；填入 cred+token 可获得角色名和精确恢复时间",
	}, nil
}

func sklandGet(cred, signToken, path string, query url.Values) ([]byte, error) {
	rawQuery := ""
	if query != nil {
		rawQuery = query.Encode()
	}
	endpoint := sklandAPIBase + path
	if rawQuery != "" {
		endpoint += "?" + rawQuery
	}
	req, err := http.NewRequest(http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	headers, err := sklandSignHeaders(cred, signToken, path, rawQuery, "")
	if err != nil {
		return nil, err
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	return doArknightsRequest(req)
}

func sklandSignHeaders(cred, signToken, path, rawQuery, body string) (map[string]string, error) {
	if cred == "" || signToken == "" {
		return nil, errors.New("森空岛签名缺少 cred 或 token")
	}
	timestamp := strconv.FormatInt(time.Now().Unix()-2, 10)
	headerValues := struct {
		Platform  string `json:"platform"`
		Timestamp string `json:"timestamp"`
		DID       string `json:"dId"`
		VName     string `json:"vName"`
	}{
		Platform:  sklandPlatform,
		Timestamp: timestamp,
		DID:       sklandDeviceID,
		VName:     sklandVName,
	}
	headerJSON, err := json.Marshal(headerValues)
	if err != nil {
		return nil, err
	}
	payload := path + rawQuery + body + timestamp + string(headerJSON)
	mac := hmac.New(sha256.New, []byte(signToken))
	_, _ = mac.Write([]byte(payload))
	hmacHex := hex.EncodeToString(mac.Sum(nil))
	sum := md5.Sum([]byte(hmacHex))
	return map[string]string{
		"Accept":           "application/json",
		"Cred":             cred,
		"Origin":           "https://www.skland.com",
		"Referer":          sklandReferer,
		"User-Agent":       sklandUserAgent,
		"X-Requested-With": "com.hypergryph.skland",
		"cred":             cred,
		"dId":              sklandDeviceID,
		"platform":         sklandPlatform,
		"sign":             hex.EncodeToString(sum[:]),
		"timestamp":        timestamp,
		"vName":            sklandVName,
	}, nil
}

func postSklandJSON(endpoint string, body any, headers map[string]string, out any) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", sklandUserAgent)
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	raw, err := doArknightsRequest(req)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return errors.New("上游返回不是有效 JSON")
	}
	return nil
}

func doArknightsRequest(req *http.Request) ([]byte, error) {
	res, err := sklandHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, arknightsMaxBody))
	if err != nil {
		return nil, err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, fmt.Errorf("HTTP %d：%s", res.StatusCode, compactText(raw, 180))
	}
	return raw, nil
}

func normalizeUnix(value int64) int64 {
	if value > 1_000_000_000_000 {
		return value / 1000
	}
	return value
}

func rawJSONString(value json.RawMessage) string {
	if len(value) == 0 {
		return ""
	}
	var text string
	if err := json.Unmarshal(value, &text); err == nil {
		return text
	}
	var number json.Number
	if err := json.Unmarshal(value, &number); err == nil {
		return number.String()
	}
	return strings.Trim(string(value), `"`)
}

func arknightsFirstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func firstNumber(data map[string]any, key string) (float64, bool) {
	if value, ok := numberValue(data[key]); ok {
		return value, true
	}
	for _, childKey := range []string{"status", "user", "player", "info"} {
		if child, ok := data[childKey].(map[string]any); ok {
			if value, ok := firstNumber(child, key); ok {
				return value, true
			}
		}
	}
	return 0, false
}

func numberValue(value any) (float64, bool) {
	switch item := value.(type) {
	case float64:
		return item, true
	case json.Number:
		number, err := item.Float64()
		return number, err == nil
	case string:
		number, err := strconv.ParseFloat(item, 64)
		return number, err == nil
	default:
		return 0, false
	}
}

func stringValue(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return ""
}

func compactText(raw []byte, limit int) string {
	text := strings.Join(strings.Fields(string(raw)), " ")
	if len(text) > limit {
		return text[:limit] + "…"
	}
	return text
}

func arknightsRandomHex(length int) string {
	if length <= 0 {
		length = 16
	}
	buffer := make([]byte, (length+1)/2)
	if _, err := rand.Read(buffer); err != nil {
		return fmt.Sprintf("%016x", time.Now().UnixNano())
	}
	return hex.EncodeToString(buffer)[:length]
}
