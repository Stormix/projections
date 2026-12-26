package goorm

import (
	"reflect"
	"testing"
)

func TestXormTags(t *testing.T) {
	spec := TagSpec("xorm:\"VARCHAR(255) UNIQUE(owner_name) NOT NULL DEFAULT 0\" json:\"x\"", Xorm)
	if *spec.SQLType != "VARCHAR(255)" || !reflect.DeepEqual(spec.Indexes, []IndexSpec{{"owner_name", true}}) ||
		*spec.Nullable || *spec.Default != "0" {
		t.Errorf("%+v", spec)
	}
	if key := TagSpec("xorm:\"pk autoincr\"", Xorm); !key.PrimaryKey || !key.AutoIncrement {
		t.Errorf("%+v", key)
	}
	if !TagSpec("xorm:\"-\"", Xorm).Skip || !TagSpec("xorm:\"extends\"", Xorm).Embed {
		t.Error("- or extends")
	}
	named := TagSpec("xorm:\"'lower_name' INDEX created\"", Xorm)
	if *named.Name != "lower_name" || named.Role != "created" || !reflect.DeepEqual(named.Indexes, []IndexSpec{{"", false}}) {
		t.Errorf("%+v", named)
	}
	// An empty quoted name is a name, and a default without a value is none.
	if empty := TagSpec("xorm:\"'' DEFAULT\"", Xorm); empty.Name == nil || *empty.Name != "" || empty.Default != nil {
		t.Errorf("%+v", empty)
	}
}

func TestGormTags(t *testing.T) {
	spec := TagSpec("gorm:\"column:sku;type:varchar(64);not null;uniqueIndex:idx_sku\" json:\"sku\"", Gorm)
	if *spec.Name != "sku" || *spec.SQLType != "varchar(64)" || *spec.Nullable ||
		!reflect.DeepEqual(spec.Indexes, []IndexSpec{{"idx_sku", true}}) {
		t.Errorf("%+v", spec)
	}
	if index := TagSpec("gorm:\"index:idx_owner,unique\"", Gorm); !reflect.DeepEqual(index.Indexes, []IndexSpec{{"idx_owner", true}}) {
		t.Errorf("%+v", index)
	}
	association := TagSpec("gorm:\"foreignKey:OwnerID;references:ID\"", Gorm)
	if *association.ForeignKey != "OwnerID" || *association.References != "ID" || association.Typed() {
		t.Errorf("%+v", association)
	}
	// A type or a serializer stores the field in one column.
	for _, tag := range []string{"gorm:\"serializer:json\"", "gorm:\"json\"", "gorm:\"type:jsonb\""} {
		if !TagSpec(tag, Gorm).Typed() {
			t.Error(tag)
		}
	}
	if orm, ok := TagORM("gorm:\"primaryKey\""); !ok || orm != Gorm {
		t.Error("gorm")
	}
	if _, ok := TagORM("json:\"x\""); ok {
		t.Error("json")
	}
	// A quoted value's escapes are decoded, as Go's StructTag.Get does.
	if name := TagSpec(`gorm:"column:user\u005fid"`, Gorm).Name; *name != "user_id" {
		t.Error(*name)
	}
}
