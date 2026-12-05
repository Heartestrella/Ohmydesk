package main

import "testing"

func TestRemoveShortcutByPathIsCaseInsensitive(t *testing.T) {
	items := []Shortcut{
		{ID: "a", Name: "A", Path: `C:\Users\Test\Desktop\A.lnk`},
		{ID: "b", Name: "B", Path: `C:\Users\Test\Desktop\B.lnk`},
	}
	got := removeShortcutByPath(items, `c:\users\test\desktop\a.lnk`)
	if len(got) != 1 || got[0].ID != "b" {
		t.Fatalf("unexpected items after remove: %#v", got)
	}
}

func TestMergeShortcutItemsReplacesSamePathAndDedupes(t *testing.T) {
	current := []Shortcut{
		{ID: "a", Name: "Old", Target: `C:\App\old.exe`, Kind: "lnk", Path: `C:\Users\Test\Desktop\A.lnk`},
		{ID: "b", Name: "App", Target: `C:\App\app.exe`, Kind: "lnk", Path: `C:\Users\Test\Desktop\B.lnk`},
	}
	added := []Shortcut{
		{ID: "a", Name: "New", Target: `C:\App\new.exe`, Kind: "lnk", Path: `C:\Users\Test\Desktop\A.lnk`},
		// 另一个桌面目录里的同名同目标项应被去重。
		{ID: "c", Name: "App", Target: `C:\App\app.exe`, Kind: "lnk", Path: `C:\Users\Public\Desktop\App.lnk`},
	}
	got := mergeShortcutItems(current, added)
	if len(got) != 2 {
		t.Fatalf("merge should not add duplicate, got %#v", got)
	}
	if got[0].Name != "New" {
		t.Fatalf("same path should be replaced, got %#v", got[0])
	}
}

func TestSortShortcutsPutsFoldersFirst(t *testing.T) {
	items := []Shortcut{
		{Name: "z.txt", Kind: "txt"},
		{Name: "B", Kind: "folder"},
		{Name: "a.exe", Kind: "lnk"},
		{Name: "A", Kind: "folder"},
	}
	sortShortcuts(items)
	want := []string{"A", "B", "a.exe", "z.txt"}
	for i, name := range want {
		if items[i].Name != name {
			t.Fatalf("position %d = %q, want %q (items=%#v)", i, items[i].Name, name, items)
		}
	}
}

func TestQueueShortcutChangeMarksOverflowWhenFull(t *testing.T) {
	s := &Server{shortcutChanges: make(chan shortcutChange, 1)}
	s.shortcutChanges <- shortcutChange{path: `C:\a.lnk`}
	s.queueShortcutChange(shortcutChange{path: `C:\b.lnk`})
	if !s.shortcutOverflow.Load() {
		t.Fatal("full channel should mark overflow")
	}
}
