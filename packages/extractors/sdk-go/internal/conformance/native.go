package main

import (
	"encoding/json"
	"errors"
	"math/big"
	"reflect"
	"sort"
	"strconv"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

// native is a protocol case's extraction with each {"native": [type, text]} in its data the number a Go extractor
// holds (an int64, a uint64, a float64, an integer of any size as a *big.Int, or json: a json.Number, as a document
// decoded with UseNumber gives it), each {"record": fields} those fields as a struct's, each {"replayed": [path, model]}
// the value the generation store holds for that path and a basis of that model alone, and each {"input": name} that
// input as Request.Inputs reads it.
func native(request *extractor.Request, e extractor.Extraction) (extractor.Extraction, error) {
	store := extractor.LoadGenerations(request)
	var failed error
	var walk func(value any) any
	walk = func(value any) any {
		switch value := value.(type) {
		case []any:
			items := make([]any, len(value))
			for index, item := range value {
				items[index] = walk(item)
			}
			return items
		case map[string]any:
			if fields, ok := value["record"].(map[string]any); ok && len(value) == 1 {
				return record(fields, walk)
			}
			if built, ok, err := marker(request, store, value); ok {
				failed = errors.Join(failed, err)
				return built
			}
			fields := make(map[string]any, len(value))
			for key, item := range value {
				fields[key] = walk(item)
			}
			return fields
		}
		return value
	}
	data := func(fields map[string]any) map[string]any {
		if fields == nil {
			return nil
		}
		walked, _ := walk(fields).(map[string]any)
		return walked
	}
	for index := range e.Entities {
		e.Entities[index].Data = data(e.Entities[index].Data)
	}
	for index := range e.Relationships {
		e.Relationships[index].Data = data(e.Relationships[index].Data)
	}
	e.Metadata = data(e.Metadata)
	return e, failed
}

// marker is the value a one-key marker object stands for, and whether value is one.
func marker(request *extractor.Request, store *extractor.Generations, value map[string]any) (any, bool, error) {
	if len(value) != 1 {
		return nil, false, nil
	}
	if given, ok := value["native"].([]any); ok && len(given) == 2 {
		kind, _ := given[0].(string)
		text, _ := given[1].(string)
		switch kind {
		case "int64":
			number, err := strconv.ParseInt(text, 10, 64)
			return number, true, err
		case "uint64":
			number, err := strconv.ParseUint(text, 10, 64)
			return number, true, err
		case "double":
			number, err := strconv.ParseFloat(text, 64)
			return number, true, err
		case "integer":
			number, ok := new(big.Int).SetString(text, 10)
			if !ok {
				return nil, true, errors.New("not an integer: " + text)
			}
			return number, true, nil
		case "json":
			decoder := json.NewDecoder(strings.NewReader(text))
			decoder.UseNumber()
			var number any
			err := decoder.Decode(&number)
			return number, true, err
		}
		return nil, true, errors.New("no native type " + kind)
	}
	if given, ok := value["replayed"].([]any); ok && len(given) == 2 {
		path, _ := given[0].(string)
		model, _ := given[1].(string)
		basis, err := extractor.NewBasis(map[string]any{"model": model})
		if err != nil {
			return nil, true, err
		}
		replayed, err := extractor.Generate(store, path, basis, func() (any, error) {
			return nil, errors.New("the generation store holds no value for " + path)
		})
		return replayed, true, err
	}
	if name, ok := value["input"].(string); ok {
		return request.Inputs()[name], true, nil
	}
	return nil, false, nil
}

// record is a struct whose fields, tagged with their JSON names, hold each of fields' values as walk builds them.
func record(fields map[string]any, walk func(any) any) any {
	names := make([]string, 0, len(fields))
	for name := range fields {
		names = append(names, name)
	}
	sort.Strings(names)
	types := make([]reflect.StructField, len(names))
	values := make([]reflect.Value, len(names))
	for index, name := range names {
		value := walk(fields[name])
		kind := reflect.TypeFor[any]()
		if value != nil {
			kind = reflect.TypeOf(value)
		}
		types[index] = reflect.StructField{Name: "F" + strconv.Itoa(index), Type: kind, Tag: reflect.StructTag(`json:"` + name + `"`)}
		values[index] = reflect.ValueOf(value)
	}
	built := reflect.New(reflect.StructOf(types)).Elem()
	for index, value := range values {
		if value.IsValid() {
			built.Field(index).Set(value)
		}
	}
	return built.Interface()
}
