package references

import "testing"

func TestStructuredPrefixDeterministic(t *testing.T) {
	year := 2021
	authors := []byte(`[{"family":"Vaswani","given":"Ashish"},{"family":"Shazeer"}]`)
	got := StructuredPrefix("vaswani2017", "Attention Is All You Need", authors, &year)
	want := "[vaswani2017 | Attention Is All You Need | Vaswani, 2021]"
	if got != want {
		t.Fatalf("prefix = %q, want %q", got, want)
	}
	// 确定性：同样输入必须逐字节一致（prompt cache / 索引重建都依赖它）。
	if again := StructuredPrefix("vaswani2017", "Attention Is All You Need", authors, &year); again != got {
		t.Fatalf("prefix not deterministic: %q vs %q", got, again)
	}
}

func TestStructuredPrefixOmitsMissingFields(t *testing.T) {
	cases := []struct {
		name   string
		cite   string
		title  string
		auth   string
		year   *int
		expect string
	}{
		{"no year", "k1", "T", `[{"family":"Li"}]`, nil, "[k1 | T | Li]"},
		{"literal author", "k2", "T", `[{"literal":"IEEE"}]`, nil, "[k2 | T | IEEE]"},
		{"year only", "k3", "T", ``, intPtr(2020), "[k3 | T | 2020]"},
		{"nothing", "", "", ``, nil, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := StructuredPrefix(c.cite, c.title, []byte(c.auth), c.year); got != c.expect {
				t.Fatalf("got %q want %q", got, c.expect)
			}
		})
	}
}

func intPtr(v int) *int { return &v }
