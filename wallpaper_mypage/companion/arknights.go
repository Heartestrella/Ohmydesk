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
	"sync"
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
	// Action 为空表示只查询；"sign" 表示顺手签到。
	Action string `json:"action"`
}

type arknightsCredential struct {
	AccountToken string `json:"accountToken"`
	AccountSnake string `json:"account_token"`
	// Content 直接对应 https://web-api.skland.com/account/info/hg 的 {"content":"..."}，
	// 用户多半会把整页 JSON 原样粘进来，这里顺手认掉。
	Content   string `json:"content"`
	Cred      string `json:"cred"`
	SignToken string `json:"signToken"`
	Token     string `json:"token"`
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
	OK          bool                 `json:"ok"`
	Source      string               `json:"source"`
	Role        *arknightsRole       `json:"role,omitempty"`
	AP          map[string]any       `json:"ap"`
	Status      map[string]any       `json:"status,omitempty"`
	Attendance  *arknightsAttendance `json:"attendance,omitempty"`
	Signed      bool                 `json:"signed,omitempty"`
	SignMessage string               `json:"signMessage,omitempty"`
	ServerTS    int64                `json:"serverTs"`
	Fetched     int64                `json:"fetchedAt"`
	Note        string               `json:"note,omitempty"`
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
		// 森空岛这两个时间戳在部分接口里是字符串，声明成 int64 会让整个
		// 响应 unmarshal 失败，所以统一按原始 JSON 收再自己转。
		CurrentTS json.RawMessage `json:"currentTs"`
		Status    json.RawMessage `json:"status"`
	} `json:"data"`
}

// statusMap 把 status 原样转成 map。森空岛返回的字段比我们声明的多，
// 写死结构体会把主线进度、注册时间这类有用信息直接丢掉。
func (e *sklandPlayerEnvelope) statusMap() map[string]any {
	if e == nil || len(e.Data.Status) == 0 {
		return map[string]any{}
	}
	var status map[string]any
	if err := json.Unmarshal(e.Data.Status, &status); err != nil {
		return map[string]any{}
	}
	if status == nil {
		return map[string]any{}
	}
	return status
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
		input.Action = r.URL.Query().Get("action")
	}
	if strings.TrimSpace(input.Credential) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "缺少森空岛凭证"})
		return
	}

	result, err := queryArknights(input.Credential, input.Role, strings.TrimSpace(input.Action))
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func queryArknights(raw, roleHint, action string) (*arknightsResult, error) {
	cred, signToken, accountToken, err := resolveArknightsCredential(raw)
	if err != nil {
		return nil, err
	}
	if accountToken == "" {
		return queryArknightsWith(cred, signToken, roleHint, action, "skland")
	}
	cred, signToken, err = arknightsCachedExchange(accountToken, false)
	if err != nil {
		return nil, err
	}
	result, err := queryArknightsWith(cred, signToken, roleHint, action, "skland-account")
	// 换来的 cred 有时会被上游提前作废（网页端重新登录、换设备都会），
	// 这时用同一张长期票再换一次通常就恢复了，比让用户重贴 token 体验好。
	if err != nil && isArknightsUnauthorized(err) {
		freshCred, freshToken, refreshErr := arknightsCachedExchange(accountToken, true)
		if refreshErr != nil {
			return nil, refreshErr
		}
		return queryArknightsWith(freshCred, freshToken, roleHint, action, "skland-account")
	}
	return result, err
}

// queryArknightsWith 拿到可签名的 cred+token 之后的所有请求都在这里，
// 直连短票和长期票换来的短票走同一条路。
func queryArknightsWith(cred, signToken, roleHint, action, source string) (*arknightsResult, error) {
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
	info, status, err := fetchArknightsInfo(cred, signToken, role.UID)
	if err != nil {
		return nil, err
	}
	if name := stringValue(status["name"]); name != "" {
		role.Name = name
	}
	if level, ok := numberValue(status["level"]); ok && level > 0 {
		role.Level = int(level)
	}
	serverTS := normalizeUnix(rawInt64(info.Data.CurrentTS))
	if serverTS == 0 {
		serverTS = time.Now().Unix()
	}
	ap, _ := status["ap"].(map[string]any)
	result := &arknightsResult{
		OK:       true,
		Source:   source,
		Role:     role,
		Status:   arknightsStatusExtras(status),
		ServerTS: serverTS,
		Fetched:  time.Now().Unix(),
	}
	result.AP = map[string]any{
		"current":              arknightsNumber(ap, "current"),
		"max":                  arknightsNumber(ap, "max"),
		"lastApAddTime":        normalizeUnix(int64(arknightsNumber(ap, "lastApAddTime"))),
		"completeRecoveryTime": normalizeUnix(int64(arknightsNumber(ap, "completeRecoveryTime"))),
	}

	if action == "sign" {
		message, signErr := signArknightsAttendance(cred, signToken, role.UID)
		if signErr != nil {
			result.SignMessage = "签到失败：" + signErr.Error()
		} else {
			result.Signed = true
			result.SignMessage = message
		}
		// 签到后重新读一次记录，卡片上的“本月签到 / 今日”才是最新值。
		if attendance, attErr := fetchArknightsAttendance(cred, signToken, role.UID, serverTS); attErr == nil {
			result.Attendance = attendance
		}
	} else if attendance, attErr := fetchArknightsAttendance(cred, signToken, role.UID, serverTS); attErr == nil {
		result.Attendance = attendance
	}
	return result, nil
}

// normalizeArknightsToken 容忍用户把整条 cookie 粘进来：取 ACCOUNT_TOKEN= 之后那一段，
// 顺带去掉引号和分号。鹰角 grant 接口要求 token 是裸 base64，带前缀会直接 400。
func normalizeArknightsToken(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return ""
	}
	if idx := strings.Index(value, "ACCOUNT_TOKEN="); idx >= 0 {
		value = value[idx+len("ACCOUNT_TOKEN="):]
		if cut := strings.IndexAny(value, ";\n\r"); cut >= 0 {
			value = value[:cut]
		}
	}
	return strings.Trim(strings.TrimSpace(value), "\"'")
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
		accountToken = normalizeArknightsToken(arknightsFirstNonEmpty(payload.AccountToken, payload.AccountSnake, payload.Content))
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
		// 网页上复制下来的多半是整页 JSON：
		// {"code":0,"data":{"content":"..."},"msg":"..."}，content 也可能在顶层。
		var wrap struct {
			Content string `json:"content"`
			Data    struct {
				Content string `json:"content"`
			} `json:"data"`
		}
		if json.Unmarshal([]byte(raw), &wrap) == nil {
			accountToken = normalizeArknightsToken(arknightsFirstNonEmpty(wrap.Content, wrap.Data.Content))
			if accountToken != "" {
				return "", "", accountToken, nil
			}
		}
		return "", "", "", errors.New("凭据 JSON 需要 cred+token、accountToken 或 content")
	}
	// 直接粘贴一整串时按 ACCOUNT_TOKEN 处理，这是普通用户最容易拿到的值。
	return "", "", normalizeArknightsToken(raw), nil
}

// 换来的 cred+sign token 实测 25–35 分钟就失效，20 分钟内复用，
// 既避免每次刷新都走两趟网络，也不会拿一张将死的票去签名。
const arknightsCredTTL = 20 * 60

type arknightsCredCache struct {
	fingerprint string
	cred        string
	token       string
	expires     int64
}

var (
	arknightsCredMu   sync.Mutex
	arknightsCredMemo arknightsCredCache
)

func arknightsTokenFingerprint(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:8])
}

// arknightsCachedExchange 把长期票换成可签名的 cred+token，命中缓存就不重复换。
func arknightsCachedExchange(accountToken string, force bool) (string, string, error) {
	fingerprint := arknightsTokenFingerprint(accountToken)
	now := time.Now().Unix()
	if !force {
		arknightsCredMu.Lock()
		if arknightsCredMemo.fingerprint == fingerprint && arknightsCredMemo.expires > now && arknightsCredMemo.cred != "" {
			cred, token := arknightsCredMemo.cred, arknightsCredMemo.token
			arknightsCredMu.Unlock()
			return cred, token, nil
		}
		arknightsCredMu.Unlock()
	}
	cred, token, _, err := exchangeArknightsToken(accountToken)
	if err != nil {
		return "", "", err
	}
	arknightsCredMu.Lock()
	arknightsCredMemo = arknightsCredCache{
		fingerprint: fingerprint,
		cred:        cred,
		token:       token,
		expires:     now + arknightsCredTTL,
	}
	arknightsCredMu.Unlock()
	return cred, token, nil
}

// isArknightsUnauthorized 判断上游是不是把票判死了：401/403 或“用户未登录”。
func isArknightsUnauthorized(err error) bool {
	if err == nil {
		return false
	}
	text := err.Error()
	return strings.Contains(text, "HTTP 401") ||
		strings.Contains(text, "HTTP 403") ||
		strings.Contains(text, "用户未登录") ||
		strings.Contains(text, "未授权")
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
	// 实测必须带 kind:1；只发 {"code":...} 会被判成 10001 参数错误。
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

func fetchArknightsInfo(cred, signToken, uid string) (*sklandPlayerEnvelope, map[string]any, error) {
	body, err := sklandGet(cred, signToken, "/api/v1/game/player/info", url.Values{"uid": {uid}})
	if err != nil {
		return nil, nil, err
	}
	var env sklandPlayerEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return nil, nil, errors.New("森空岛玩家信息不是有效 JSON")
	}
	if env.Code != 0 {
		return nil, nil, fmt.Errorf("读取玩家信息失败：%s", arknightsFirstNonEmpty(env.Message, "凭证可能已失效"))
	}
	status := env.statusMap()
	ap, _ := status["ap"].(map[string]any)
	current, _ := numberValue(ap["current"])
	max, _ := numberValue(ap["max"])
	if current <= 0 && max <= 0 {
		return nil, nil, errors.New("森空岛没有返回理智数据")
	}
	return &env, status, nil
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

// ---------------------------------------------------------------
// 签到
// ---------------------------------------------------------------

const sklandArknightsGameID = 1

// sklandLocation 固定东八区：森空岛的“今天”按服务器日切，跨日判断不能跟着宿主机走。
var sklandLocation = time.FixedZone("CST", 8*3600)

type arknightsAttendance struct {
	Total   int     `json:"total"`
	Today   bool    `json:"today"`
	Records []int64 `json:"records,omitempty"`
}

type sklandAttendanceEnvelope struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    struct {
		Total   int `json:"total"`
		Records []struct {
			GameID json.RawMessage `json:"gameId"`
			TS     json.RawMessage `json:"ts"`
		} `json:"records"`
	} `json:"data"`
}

func fetchArknightsAttendance(cred, signToken, uid string, serverTS int64) (*arknightsAttendance, error) {
	body, err := sklandGet(cred, signToken, "/api/v1/game/attendance", url.Values{"uid": {uid}})
	if err != nil {
		return nil, err
	}
	var env sklandAttendanceEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return nil, errors.New("签到记录不是有效 JSON")
	}
	if env.Code != 0 {
		return nil, fmt.Errorf("读取签到记录失败：%s", arknightsFirstNonEmpty(env.Message, "凭证可能已失效"))
	}
	out := &arknightsAttendance{Total: env.Data.Total}
	for _, record := range env.Data.Records {
		stamp := normalizeUnix(rawInt64(record.TS))
		if stamp <= 0 {
			continue
		}
		out.Records = append(out.Records, stamp)
		if sameArknightsDay(stamp, serverTS) {
			out.Today = true
		}
	}
	if out.Total <= 0 {
		out.Total = len(out.Records)
	}
	return out, nil
}

// signArknightsAttendance 返回给用户看的文案；今天已经签过不算失败。
func signArknightsAttendance(cred, signToken, uid string) (string, error) {
	body, err := sklandPost(cred, signToken, "/api/v1/game/attendance", map[string]any{
		"uid":    uid,
		"gameId": sklandArknightsGameID,
	})
	if err != nil {
		if isArknightsSignedAlready(err.Error()) {
			return "今天已经签到过了", nil
		}
		return "", err
	}
	var env sklandEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return "", errors.New("签到返回不是有效 JSON")
	}
	if env.Code != 0 {
		message := arknightsFirstNonEmpty(env.Message, "签到失败")
		if isArknightsSignedAlready(message) {
			return message, nil
		}
		return "", errors.New(message)
	}
	return "签到成功", nil
}

func isArknightsSignedAlready(text string) bool {
	return strings.Contains(text, "已签到") || strings.Contains(text, "重复")
}

func sameArknightsDay(a, b int64) bool {
	if a <= 0 {
		return false
	}
	if b <= 0 {
		b = time.Now().Unix()
	}
	x := time.Unix(a, 0).In(sklandLocation)
	y := time.Unix(b, 0).In(sklandLocation)
	return x.Year() == y.Year() && x.YearDay() == y.YearDay()
}

// arknightsStatusExtras 只把基础类型透给前端：对象类字段（头像、干员列表）
// 体积大又没用，直接丢掉；前端按已知键名渲染。
func arknightsStatusExtras(status map[string]any) map[string]any {
	out := map[string]any{}
	for key, value := range status {
		switch key {
		case "ap", "avatar", "charInfo", "name", "level", "server", "channel", "uid":
			continue
		}
		switch item := value.(type) {
		case string:
			if strings.TrimSpace(item) != "" {
				out[key] = item
			}
		case float64, bool, json.Number:
			out[key] = item
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func arknightsNumber(data map[string]any, key string) float64 {
	value, _ := numberValue(data[key])
	return value
}

func sklandPost(cred, signToken, path string, body any) ([]byte, error) {
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequest(http.MethodPost, sklandAPIBase+path, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	// 签名覆盖的必须是真正发出去的字节，所以用同一份 payload 生成 header。
	headers, err := sklandSignHeaders(cred, signToken, path, "", string(payload))
	if err != nil {
		return nil, err
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	req.Header.Set("Content-Type", "application/json")
	return doArknightsRequest(req)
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

// rawInt64 兼容上游把时间戳写成字符串或数字两种情况。
func rawInt64(value json.RawMessage) int64 {
	text := strings.TrimSpace(rawJSONString(value))
	if text == "" {
		return 0
	}
	number, err := strconv.ParseInt(text, 10, 64)
	if err != nil {
		return 0
	}
	return number
}

func rawJSONString(value json.RawMessage) string {	if len(value) == 0 {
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
