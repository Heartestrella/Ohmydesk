// 加密与压缩辅助：网易云 weapi/eapi、QQ 三重 DES 前置、zlib 解压。
package main

import (
	"bytes"
	"compress/flate"
	"compress/zlib"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math/big"
)

// aesCBCEncode 网易云 weapi 的 AES-CBC（两次加密中的每一次）。
func aesCBCEncode(plain, key, iv string) (string, error) {
	block, err := aes.NewCipher([]byte(key))
	if err != nil {
		return "", err
	}
	pad := aes.BlockSize - len([]byte(plain))%aes.BlockSize
	padded := append([]byte(plain), bytes.Repeat([]byte{byte(pad)}, pad)...)
	out := make([]byte, len(padded))
	cipher.NewCBCEncrypter(block, []byte(iv)).CryptBlocks(out, padded)
	return base64.StdEncoding.EncodeToString(out), nil
}

// rsaEncryptReverse 网易云 weapi 的 RSA：明文反转后用公钥 (e=010001) 加密，输出 256 位十六进制。
func rsaEncryptReverse(text []byte) (string, error) {
	// 反转
	for i, j := 0, len(text)-1; i < j; i, j = i+1, j-1 {
		text[i], text[j] = text[j], text[i]
	}
	modulus, _ := new(big.Int).SetString(
		"00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7", 16)
	pub, _ := new(big.Int).SetString("010001", 16)
	m := new(big.Int).SetBytes(text)
	if m.Cmp(modulus) >= 0 {
		return "", errors.New("rsa: message too long")
	}
	c := new(big.Int).Exp(m, pub, modulus)
	return hex.EncodeToString(c.Bytes()), nil
}

// aesECBEncrypt 网易云 eapi 的 AES-ECB。
func aesECBEncrypt(plain, key []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	pad := aes.BlockSize - len(plain)%aes.BlockSize
	padded := append([]byte(plain), bytes.Repeat([]byte{byte(pad)}, pad)...)
	out := make([]byte, len(padded))
	for i := 0; i < len(padded); i += aes.BlockSize {
		block.Encrypt(out[i:i+aes.BlockSize], padded[i:i+aes.BlockSize])
	}
	return out, nil
}

// randomHex 生成 n 字节的随机十六进制串（长度 2n）。
func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// inflate 解压：先按 zlib（带头）尝试，失败再按裸 deflate。
func inflate(data []byte) []byte {
	if zr, err := zlib.NewReader(bytes.NewReader(data)); err == nil {
		out, err := io.ReadAll(io.LimitReader(zr, 8<<20))
		zr.Close()
		if err == nil && len(out) > 0 {
			return out
		}
	}
	fr := flate.NewReader(bytes.NewReader(data))
	defer fr.Close()
	out, err := io.ReadAll(io.LimitReader(fr, 8<<20))
	if err != nil && len(out) == 0 {
		return nil
	}
	return out
}

// decodeUseNumber 解析 JSON 并保留数字原样（id 可能超出 float64 精度）。
func decodeUseNumber(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	return dec.Decode(v)
}
