"""
Runs the generated SHACL shapes over each converted document, with the ontology alongside and no
inference, and prints one JSON object: per document, its results by severity.

    python tools/model/validate_rdf.py <folder>

The folder holds omc-ontology.ttl, omc-shapes.ttl and instances/*.ttl, as seed-parity.mjs writes
them. Needs rdflib and pyshacl (python -m pip install pyshacl). Reads only that folder.
"""
import json
import logging
import os
import sys

from pyshacl import validate
from rdflib import Graph, Namespace, RDF

# A wrongly typed literal is SHACL's to report, not rdflib's to log.
logging.getLogger('rdflib.term').setLevel(logging.CRITICAL)

SH = Namespace('http://www.w3.org/ns/shacl#')

folder = sys.argv[1]
ontology = Graph().parse(os.path.join(folder, 'omc-ontology.ttl'), format='turtle')
shapes = Graph().parse(os.path.join(folder, 'omc-shapes.ttl'), format='turtle')

report = {}
instances = os.path.join(folder, 'instances')
for name in sorted(os.listdir(instances)):
    if not name.endswith('.ttl'):
        continue
    data = Graph().parse(os.path.join(instances, name), format='turtle')
    _, results, _ = validate(data, shacl_graph=shapes, ont_graph=ontology, inference='none', allow_infos=True, allow_warnings=True)
    found = []
    # Only the report's own results: an sh:or's nested results come back as sh:detail too.
    top = next(results.subjects(RDF.type, SH.ValidationReport))
    for result in results.objects(top, SH.result):
        found.append({
            'severity': str(results.value(result, SH.resultSeverity)).rsplit('#', 1)[-1],
            'focus': str(results.value(result, SH.focusNode) or ''),
            'path': str(results.value(result, SH.resultPath) or ''),
            'shape': str(results.value(result, SH.sourceShape) or ''),
            'message': str(results.value(result, SH.resultMessage) or ''),
        })
    report[name[:-4]] = {'triples': len(data), 'results': found}

print(json.dumps(report))
