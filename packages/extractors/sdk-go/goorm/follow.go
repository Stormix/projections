package goorm

// Following a call's receiver, step by step, to what it is: a value of an ORM's types, a struct the source declares, a
// package or a function of one, or something the proof can't follow.

// value is what an expression is: its kind, and the ORM, directory or struct name the kind has.
type value struct {
	kind         valueKind
	orm          ORM
	directory    string
	hasDirectory bool
	name         string
}

// madeOnORM is whether made, in the file file at index, is made on the ORM it belongs to.
func (p *packages) madeOnORM(index int, file *File, made *call) bool {
	if made.unfollowed {
		return false
	}
	at := site{made.scope, made.position}
	if made.name == registry {
		directory, ok := "", false
		switch {
		case len(made.receiver) == 0:
			directory, ok = file.Directory, true
		case len(made.receiver) == 1 && !made.receiver[0].called:
			if first := p.first(index, file, at, made.receiver[0]); first.kind == valuePackage && first.hasDirectory {
				directory, ok = first.directory, true
			}
		}
		declared, known := p.packages[directory]
		return ok && known && declared.declaresRegistry && declared.orms[Xorm]
	}
	switch receiver := p.value(index, file, at, made.receiver); receiver.kind {
	case valueORM:
		return receiver.orm == made.orm
	case valueStruct:
		declared, ok := p.packages[receiver.directory]
		if !ok {
			return false
		}
		orm, embeds := declared.embeds[receiver.name]
		return embeds && orm == made.orm
	default:
		return false
	}
}

// value is what the expression steps, at at of the file file at index, is.
func (p *packages) value(index int, file *File, at site, steps []step) value {
	if len(steps) == 0 {
		return unknown
	}
	known := p.first(index, file, at, steps[0])
	for _, next := range steps[1:] {
		known = p.then(known, next)
	}
	return known
}

// first is what an expression's first name is: the name declared in the nearest block around it, else an import,
// else its package's variable or function.
func (p *packages) first(index int, file *File, at site, first step) value {
	if local, ok := p.local(index, file, at, first.name); ok {
		if first.called {
			return unknown
		}
		return local
	}
	if path, ok := file.Imports[first.name]; ok {
		if orm, ok := ormOfImport(path); ok {
			return value{kind: valueORMPackage, orm: orm}
		}
		directory, ok := packageDirectory(path, p.modules, p.directories)
		return value{kind: valuePackage, directory: directory, hasDirectory: ok}
	}
	declared, ok := p.packages[file.Directory]
	if !ok {
		return unknown
	}
	return declared.member(first)
}

// local is the value of name at at as the nearest block around it that declares it before at binds it (unknown when it
// can't be followed), or false when no block does.
func (p *packages) local(index int, file *File, at site, name string) (value, bool) {
	for block := at.scope; block != packageScope; {
		positions := p.locals[localKey{index, block, name}]
		latest, found := -1, false
		for position := range positions {
			if position < at.position && position > latest {
				latest, found = position, true
			}
		}
		if found {
			declaration := positions[latest]
			if declaration.unfollowed {
				return unknown, true
			}
			return declaration.value, true
		}
		if block < 0 || block >= len(file.blocks) {
			break
		}
		block = file.blocks[block]
	}
	return unknown, false
}

// then is what next after known is: a call of an ORM's package, or a method of its value, gives an ORM's value; a
// repository package's name is the variable or function it declares; a struct's, its field or method (an embedded ORM
// type's methods being its own).
func (p *packages) then(known value, next step) value {
	switch {
	case (known.kind == valueORMPackage || known.kind == valueORM) && next.called:
		return value{kind: valueORM, orm: known.orm}
	case known.kind == valuePackage && known.hasDirectory:
		declared, ok := p.packages[known.directory]
		if !ok {
			return unknown
		}
		return declared.member(next)
	case known.kind == valueStruct:
		declared, ok := p.packages[known.directory]
		if !ok {
			return unknown
		}
		return declared.structMember(known.name, next)
	default:
		return unknown
	}
}

// member is the package-level variable, or the result of the function, named names.
func (d *declaredPackage) member(named step) value {
	names := d.values
	if named.called {
		names = d.functions
	}
	return names[named.name]
}

// structMember is the field, or the result of the method, named names on a value of the struct name.
func (d *declaredPackage) structMember(name string, named step) value {
	key := [2]string{name, named.name}
	if !named.called {
		return d.fields[key]
	}
	if returned, ok := d.methods[key]; ok {
		return returned
	}
	if orm, ok := d.embeds[name]; ok {
		return value{kind: valueORM, orm: orm}
	}
	return unknown
}
