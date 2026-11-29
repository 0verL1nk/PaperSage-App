package citations

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

func TestResolveHandler(t *testing.T) {
	gin.SetMode(gin.TestMode)
	server := newFixtureServer(t, bodyHandler("application/json", testCrossrefWork))
	service := newTestService(t, server.URL)

	router := gin.New()
	// 与 auth.AuthRequired 注入的上下文键一致（键未导出，测试里按同名字符串设置）。
	stubAuth := func(c *gin.Context) {
		c.Set("papersage.user", &store.User{BaseModel: store.BaseModel{ID: store.MustNewUUID()}})
		c.Next()
	}
	Mount(router.Group("/api/v1"), stubAuth, service)

	do := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/citations/resolve", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	t.Run("malformed body", func(t *testing.T) {
		rec := do(`{`)
		assert.Equal(t, http.StatusUnprocessableEntity, rec.Code)
		var envelope struct {
			Code int `json:"code"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &envelope))
		assert.Equal(t, http.StatusUnprocessableEntity, envelope.Code)
	})

	t.Run("invalid identifier", func(t *testing.T) {
		rec := do(`{"identifier":"not-an-id"}`)
		assert.Equal(t, http.StatusBadRequest, rec.Code)
		var envelope struct {
			Code int    `json:"code"`
			Info string `json:"info"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &envelope))
		assert.Equal(t, http.StatusBadRequest, envelope.Code)
		assert.Equal(t, "Invalid citation identifier", envelope.Info)
	})

	t.Run("success", func(t *testing.T) {
		rec := do(`{"identifier":"https://doi.org/10.1000/xyz123"}`)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var envelope struct {
			Code int    `json:"code"`
			Data Result `json:"data"`
		}
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &envelope))
		assert.Equal(t, http.StatusOK, envelope.Code)
		assert.Equal(t, "doi", envelope.Data.Kind)
		assert.Contains(t, envelope.Data.Entry.BibTeX, "@article{zhang2023large,")
	})
}
