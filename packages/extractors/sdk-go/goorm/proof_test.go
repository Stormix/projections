package goorm

import (
	"reflect"
	"testing"
)

// expectRegistered checks the models sources register, in order, once their calls are proven.
func expectRegistered(t *testing.T, sources [][2]string, want []string) {
	t.Helper()
	var files []File
	for _, source := range sources {
		files = append(files, Read(source[0], source[1]))
	}
	prove(files, nil)
	var names []string
	for _, file := range files {
		for _, registration := range file.Registrations {
			names = append(names, registration.Name)
		}
	}
	if !reflect.DeepEqual(names, want) {
		t.Errorf("registered %v, want %v", names, want)
	}
}

func TestAPackageFunctionNamedSyncRegistersNothing(t *testing.T) {
	// A plain function of another package, called with composite literals, as an ORM's Sync would be.
	agent := `package agent

import (
	"example.com/app/lib"
	localproxycfg "example.com/app/proxycfg/local"
)

func (a *Agent) Start() {
	go localproxycfg.Sync(&lib.StopChannelContext{StopCh: a.shutdownCh}, localproxycfg.SyncConfig{Manager: a.proxyConfig})
}
`
	local := "package local\n\nfunc Sync(ctx context.Context, cfg SyncConfig) {}\n\ntype SyncConfig struct {\n\tManager any\n}\n"
	expectRegistered(t, [][2]string{{"agent/agent.go", agent}, {"proxycfg/local/sync.go", local}}, nil)
	// Nor does a method of a value that isn't the ORM's, in a package that imports it.
	other := "package main\n\nimport \"xorm.io/xorm\"\n\nvar engine *xorm.Engine\n\nfunc run(c *Cache) { c.Sync(new(User)); Sync(new(User)); engine.Sync(new(Repo)) }\n"
	expectRegistered(t, [][2]string{{"main.go", other}}, []string{"Repo"})
}

func TestCallsOnTheOrmSValuesRegisterTheirModels(t *testing.T) {
	main := `package main

import (
	"example.com/app/database"
	"gorm.io/gorm"
	"xorm.io/xorm"
)

type Store struct {
	db *gorm.DB
}

func (s *Store) Migrate() { s.db.AutoMigrate(&Order{}) }

func main() {
	db, err := gorm.Open(dialector, &gorm.Config{})
	db.WithContext(ctx).AutoMigrate(&User{})
	database.DB.Migrator().AutoMigrate(&Post{})
	x, _ := xorm.NewEngine("sqlite3", "app.db")
	sess := x.NewSession()
	sess.Sync2(new(Repo))
	engine().Sync(new(Star))
	x.AutoMigrate(&Wrong{})
}

func engine() *xorm.Engine { return nil }
`
	database := "package database\n\nimport \"gorm.io/gorm\"\n\nvar DB *gorm.DB\n"
	expectRegistered(t, [][2]string{{"main.go", main}, {"database/database.go", database}}, []string{"Order", "User", "Post", "Repo", "Star"})
}

func TestAReceiverSOwnTypeAndFunctionDecide(t *testing.T) {
	// A field named as the ORM's field of another struct is the type its own struct declares.
	worker := `package main

import "gorm.io/gorm"

type Store struct {
	db *gorm.DB
}

type Worker struct {
	db *Cache
}

type Cache struct{}

func (w *Worker) Run() { w.db.AutoMigrate(&Config{}) }

func (s *Store) Migrate() { s.db.AutoMigrate(&User{}) }
`
	expectRegistered(t, [][2]string{{"main.go", worker}}, []string{"User"})
	// A parameter is its own function's: another function's of the same name is another value.
	scoped := `package main

import "gorm.io/gorm"

func migrate(db *gorm.DB) { db.AutoMigrate(&User{}) }

func run(db *Cache) { db.AutoMigrate(&Config{}) }
`
	expectRegistered(t, [][2]string{{"main.go", scoped}}, []string{"User"})
}

func TestADeclarationHidesTheSameNameOutsideItsBlock(t *testing.T) {
	main := `package main

import "xorm.io/xorm"

var engine *xorm.Engine

func run(x *xorm.Engine) {
	{
		x := &Cache{}
		x.Sync(new(Config))
	}
	x.Sync(new(User))
}

func other() {
	engine := new(Cache)
	engine.Sync(new(Setting))
}

func sync() { engine.Sync(new(Repo)) }
`
	expectRegistered(t, [][2]string{{"main.go", main}}, []string{"User", "Repo"})
}

func TestADeclarationCountsFromWhereItIsAndVarGroupsDeclare(t *testing.T) {
	main := `package main

import "gorm.io/gorm"

var (
	db, err = gorm.Open(dialector, &gorm.Config{})
)

func migrate(ctx context.Context) {
	db.AutoMigrate(&User{})
	{
		db := db.WithContext(ctx)
		db.AutoMigrate(&Order{})
	}
	db.AutoMigrate(&Post{})
	var (
		db = new(Cache)
	)
	db.AutoMigrate(&Config{})
}
`
	expectRegistered(t, [][2]string{{"main.go", main}}, []string{"User", "Order", "Post"})
}

func TestAStatementSNamesAreItsOwn(t *testing.T) {
	main := `package main

import "gorm.io/gorm"

func migrate(db *gorm.DB, caches []*Cache) {
	for _, db := range caches {
		db.AutoMigrate(&Config{})
	}
	if db := new(Cache); db != nil {
		db.AutoMigrate(&Setting{})
	} else {
		db.AutoMigrate(&Flag{})
	}
	if tx, err := gorm.Open(dialector, &gorm.Config{}); err == nil {
		tx.AutoMigrate(&Account{})
	}
	if tx, err := gorm.Open(dialector); err != nil {
		return
	} else if ready {
		tx.AutoMigrate(&Order{})
	}
	switch n {
	case 1:
		db := new(Cache)
		db.AutoMigrate(&Option{})
	case 2:
		db.AutoMigrate(&Post{})
	}
	db.AutoMigrate(&User{})
}
`
	expectRegistered(t, [][2]string{{"main.go", main}}, []string{"Account", "Order", "Post", "User"})
}

func TestNamesBindInTheBlocksGoBindsThemIn(t *testing.T) {
	// A brace among the parameters doesn't end the function's block; each of several expressions is its own name's;
	// a name of several already declared in the block is reused, keeping its type; a `for` body is a block within its
	// header's, so the same names there are declared again; a line may break after any comma of a list; and a function
	// type's parameters, a function's result type's included, are its own.
	main := `package main

import "gorm.io/gorm"

var db *Cache

func migrate(opts struct{}, db *gorm.DB) { db.AutoMigrate(&User{}) }

func copied(x, y *gorm.DB) {
	a, b := x, y
	b.AutoMigrate(&Order{})
}

func refresh(db *gorm.DB) (bool, *gorm.DB) { return true, db }

func reused(db *gorm.DB) {
	ready, db := refresh(db)
	db.AutoMigrate(&Post{})
}

func loop(db *gorm.DB) {
	for tx := db; tx != nil; {
		tx, err := cache()
		tx.AutoMigrate(&Config{})
	}
}

func cache() (*Cache, error) { return nil, nil }

func shadow(db *gorm.DB) {
	{
		db,
			err := cache()
		db.AutoMigrate(&Ghost{})
	}
}

func literal(db *gorm.DB) {
	_, tx := 0, db
	tx.AutoMigrate(&Account{})
}

func wrapped(db,
	other *gorm.DB) {
	db.AutoMigrate(&Star{})
}

func run(db *gorm.DB) {
	var callback func(db *Cache)
	_ = callback
	db.AutoMigrate(&Hook{})
}

func handler(db *gorm.DB) func(c *Context) (int, error) {
	return func(c *Context) (int, error) { return 0, db.AutoMigrate(&Route{}) }
}

func fake() { db.AutoMigrate(&Fake{}) }
`
	expectRegistered(t, [][2]string{{"main.go", main}}, []string{"User", "Order", "Post", "Account", "Star", "Hook", "Route"})
	// A function returning a directional channel has its own block, so its parameter hides the package's variable.
	channel := `package main

import "xorm.io/xorm"

var engine *xorm.Engine

func run(engine *Cache) <-chan error {
	engine.Sync(new(Config))
	return nil
}

func sync() { engine.Sync(new(Repo)) }
`
	expectRegistered(t, [][2]string{{"main.go", channel}}, []string{"Repo"})
	// A file may end without a line break, after a value.
	expectRegistered(t, [][2]string{{"main.go", "package main\n\nimport \"gorm.io/gorm\"\n\nvar db = &gorm.DB{}"}}, nil)
	// A struct a function declares doesn't stand in for the package's struct of the same name, nor the package's for it
	// from where it's declared on.
	local := `package main

import "gorm.io/gorm"

type Store struct {
	db *gorm.DB
}

func (s *Store) Migrate() { s.db.AutoMigrate(&User{}) }

func cached() {
	type Store struct {
		db *Cache
	}
	s := &Store{}
	s.db.AutoMigrate(&Fake{})
}

func later() {
	s := &Store{}
	s.db.AutoMigrate(&Item{})
	type Store struct {
		db *Cache
	}
}
`
	expectRegistered(t, [][2]string{{"main.go", local}}, []string{"User", "Item"})
}

func TestAFunctionLiteralSParametersAreItsOwn(t *testing.T) {
	main := `package main

import "gorm.io/gorm"

func migrate(db *gorm.DB) error {
	return db.Transaction(func(tx *gorm.DB) error { return tx.AutoMigrate(&User{}) })
}
`
	expectRegistered(t, [][2]string{{"main.go", main}}, []string{"User"})
}

func TestNamedResultsLiteralsAndEmbeddedOrmTypes(t *testing.T) {
	main := `package main

import "gorm.io/gorm"

type Store struct {
	*gorm.DB
}

func open() (db *gorm.DB, err error) { return nil, nil }

func main() {
	conn, err := open()
	conn.AutoMigrate(&User{})
	store := &Store{DB: conn}
	store.AutoMigrate(&Order{})
	store.DB.AutoMigrate(&Post{})
}
`
	expectRegistered(t, [][2]string{{"main.go", main}}, []string{"User", "Order", "Post"})
}

func TestRegisterModelCountsWhereItsPackageWrapsXorm(t *testing.T) {
	db := "package db\n\nimport \"xorm.io/xorm\"\n\nvar x *xorm.Engine\n\nfunc RegisterModel(bean any) {}\n"
	user := "package user\n\nimport \"example.com/forge/models/db\"\n\nfunc init() { db.RegisterModel(new(User)) }\n"
	expectRegistered(t, [][2]string{{"models/db/engine.go", db}, {"models/user/user.go", user}}, []string{"User"})
	// A RegisterModel of a package that doesn't import xorm is someone else's.
	plain := "package db\n\nfunc RegisterModel(bean any) {}\n"
	expectRegistered(t, [][2]string{{"models/db/engine.go", plain}, {"models/user/user.go", user}}, nil)
}
