(function () {
  'use strict';

  const maxFileSize = 20 * 1024 * 1024;
  const maxPartSize = 16 * 1024 * 1024;
  const maxUnpackedSize = 64 * 1024 * 1024;
  const utf8 = new TextDecoder();
  const nameHeaders = new Set([
    '姓名', '名字', '姓名(必填)', '人员姓名', '员工姓名', '参与人姓名', '参与者姓名',
    '参会人姓名', '嘉宾姓名', '学员姓名', '学生姓名', '参与人', '参与者', '嘉宾',
    'name', 'fullname', 'participantname', 'employeename', 'guestname'
  ]);
  const companyHeaders = new Set([
    '公司', '公司名', '公司名称', '公司全称', '公司(必填)', '公司名称(必填)', '所在公司', '所属公司',
    '单位', '单位名称', '单位全称', '所在单位', '所属单位', '工作单位', '参会单位',
    '企业', '企业名', '企业名称', '企业全称', '所在企业', '所属企业',
    '公司/单位', '单位/公司', '公司/机构', '公司或单位', '公司(单位)', '单位(公司)',
    '组织', '组织名称', '机构', '机构名称', '客户公司',
    'company', 'companyname', 'organization', 'organizationname', 'organisation', 'organisationname',
    'org', 'affiliation', 'employer', 'employername'
  ]);

  function invalidWorkbook() {
    return new Error('无法读取此 Excel 文件，请检查文件是否损坏或重新另存为 .xlsx。');
  }

  function sizeError() {
    return new Error('Excel 名单太大，请将所需的姓名列复制到一个较小的 .xlsx 文件。');
  }

  function openArchive(buffer) {
    const data = new DataView(buffer);
    if (data.byteLength < 22) throw invalidWorkbook();

    let tail = data.byteLength - 22;
    const firstPossibleTail = Math.max(0, tail - 65535);
    while (tail >= firstPossibleTail) {
      if (data.getUint32(tail, true) === 0x06054b50 && tail + 22 + data.getUint16(tail + 20, true) === data.byteLength) break;
      tail -= 1;
    }
    if (tail < firstPossibleTail || data.getUint16(tail + 4, true) || data.getUint16(tail + 6, true)) throw invalidWorkbook();

    const entries = new Map();
    const count = data.getUint16(tail + 10, true);
    const centralLength = data.getUint32(tail + 12, true);
    const centralStart = data.getUint32(tail + 16, true);
    const end = centralStart + centralLength;
    let cursor = centralStart;
    if (end > tail || count !== data.getUint16(tail + 8, true)) throw invalidWorkbook();

    for (let index = 0; index < count; index += 1) {
      if (cursor + 46 > end || data.getUint32(cursor, true) !== 0x02014b50) throw invalidWorkbook();
      const nameLength = data.getUint16(cursor + 28, true);
      const next = cursor + 46 + nameLength + data.getUint16(cursor + 30, true) + data.getUint16(cursor + 32, true);
      if (next > end) throw invalidWorkbook();

      const name = utf8.decode(new Uint8Array(buffer, cursor + 46, nameLength));
      entries.set(name, {
        flags: data.getUint16(cursor + 8, true),
        method: data.getUint16(cursor + 10, true),
        packedSize: data.getUint32(cursor + 20, true),
        unpackedSize: data.getUint32(cursor + 24, true),
        offset: data.getUint32(cursor + 42, true)
      });
      cursor = next;
    }

    let totalUnpackedSize = 0;
    return async function readPart(name) {
      const entry = entries.get(name);
      if (!entry || (entry.flags & 1) || entry.offset + 30 > centralStart ||
          data.getUint32(entry.offset, true) !== 0x04034b50) throw invalidWorkbook();
      totalUnpackedSize += entry.unpackedSize;
      if (entry.unpackedSize > maxPartSize || totalUnpackedSize > maxUnpackedSize) throw sizeError();

      const start = entry.offset + 30 + data.getUint16(entry.offset + 26, true) + data.getUint16(entry.offset + 28, true);
      if (start + entry.packedSize > centralStart) throw invalidWorkbook();
      const packed = new Uint8Array(buffer, start, entry.packedSize);

      if (entry.method === 0 && entry.packedSize === entry.unpackedSize) return packed;
      if (entry.method !== 8) throw invalidWorkbook();
      return inflatePart(packed, entry.unpackedSize);
    };
  }

  async function inflatePart(packed, size) {
    const output = new Uint8Array(size);
    let offset = 0;
    let reader;
    try {
      const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      reader = stream.getReader();
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        if (offset + chunk.value.length > size) {
          await reader.cancel();
          throw invalidWorkbook();
        }
        output.set(chunk.value, offset);
        offset += chunk.value.length;
      }
    } catch (error) {
      throw invalidWorkbook();
    } finally {
      reader?.releaseLock();
    }
    if (offset !== size) throw invalidWorkbook();
    return output;
  }

  async function readXml(readPart, path) {
    const bytes = await readPart(path);
    const text = bytes[0] === 255 && bytes[1] === 254 ? new TextDecoder('utf-16le').decode(bytes)
      : bytes[0] === 254 && bytes[1] === 255 ? new TextDecoder('utf-16be').decode(bytes) : utf8.decode(bytes);
    if (text.includes('<!DOCTYPE')) throw invalidWorkbook();
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    if (!xml.documentElement || xml.getElementsByTagNameNS('*', 'parsererror').length) throw invalidWorkbook();
    return xml;
  }

  function partPath(base, target) {
    if (!target || target.includes('\\') || /[:?#]/.test(target)) throw invalidWorkbook();
    const parts = target.startsWith('/') ? [] : base.split('/').slice(0, -1);
    for (const component of target.split('/')) {
      if (component === '..') {
        if (!parts.length) throw invalidWorkbook();
        parts.pop();
      } else if (component && component !== '.') {
        parts.push(component);
      }
    }
    return parts.join('/');
  }

  function directChild(element, name) {
    return Array.from(element.children).find(child => child.localName === name);
  }

  function cellText(stringElement) {
    if (!stringElement) return '';
    return Array.from(stringElement.children, child => {
      if (child.localName === 't') return child.textContent;
      return child.localName === 'r' ? directChild(child, 't')?.textContent || '' : '';
    }).join('');
  }

  function columnIndex(reference, nextColumn) {
    const column = /^([a-z]{1,3})[0-9]+$/i.exec(reference)?.[1];
    if (!column) return nextColumn;
    return Array.from(column.toUpperCase()).reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  }

  function readRows(sheet, sharedStrings) {
    const sheetData = directChild(sheet.documentElement, 'sheetData');
    if (!sheetData) return [];

    const rows = [];
    for (const row of sheetData.children) {
      if (row.localName !== 'row') continue;
      const values = new Map();
      let nextColumn = 0;
      for (const cell of row.children) {
        if (cell.localName !== 'c') continue;
        const column = columnIndex(cell.getAttribute('r') || '', nextColumn);
        nextColumn = column + 1;
        const type = cell.getAttribute('t');
        let value = '';
        if (type === 'inlineStr') {
          value = cellText(directChild(cell, 'is'));
        } else if (type === 's') {
          const index = Number.parseInt(directChild(cell, 'v')?.textContent, 10);
          value = sharedStrings[index] || '';
        } else if (type === 'str' || type === 'n' || !type) {
          value = directChild(cell, 'v')?.textContent || '';
        }
        value = value.trim();
        if (value) values.set(column, value);
      }
      if (values.size) rows.push(values);
    }
    return rows;
  }

  function findHeader(rows) {
    for (let index = 0; index < Math.min(rows.length, 30); index += 1) {
      let nameColumn;
      let companyColumn;
      for (const [column, value] of rows[index]) {
        const normalized = value.normalize('NFKC').toLowerCase().replace(/\s/g, '').replace(/[:：*]+$/g, '');
        if (nameColumn === undefined && nameHeaders.has(normalized)) nameColumn = column;
        if (companyColumn === undefined && companyHeaders.has(normalized)) companyColumn = column;
      }
      if (nameColumn !== undefined) return { index, nameColumn, companyColumn };
    }
    return null;
  }

  function isParticipantName(value) {
    return value && !/^[+-]?(?:\p{N}+(?:[.,]\p{N}+)*|[.,]\p{N}+)(?:e[+-]?\p{N}+)?%?$/iu.test(value);
  }

  function readParticipantsFromRows(rows, { nameColumn, companyColumn, index = -1 }) {
    const participants = [];
    for (let rowIndex = index + 1; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      const name = row.get(nameColumn);
      if (isParticipantName(name)) participants.push({ name, company: row.get(companyColumn) || '' });
    }
    return participants;
  }

  async function readParticipants(blob) {
    if (blob.size > maxFileSize) throw sizeError();
    const readPart = openArchive(await blob.arrayBuffer());
    const workbookPath = 'xl/workbook.xml';
    const workbook = await readXml(readPart, workbookPath);
    const links = await readXml(readPart, 'xl/_rels/workbook.xml.rels');
    const relationships = Array.from(links.getElementsByTagNameNS('*', 'Relationship'))
      .filter(node => node.getAttribute('TargetMode') !== 'External');
    const findRelationship = (type, id) => relationships.find(node => {
      return node.getAttribute('Type')?.endsWith('/' + type) && (id === undefined || node.getAttribute('Id') === id);
    });

    const stringsLink = findRelationship('sharedStrings');
    let sharedStrings = [];
    if (stringsLink) {
      const strings = await readXml(readPart, partPath(workbookPath, stringsLink.getAttribute('Target')));
      sharedStrings = Array.from(strings.getElementsByTagNameNS('*', 'si'), cellText);
    }

    let fallback = [];
    for (const sheet of workbook.getElementsByTagNameNS('*', 'sheet')) {
      const id = Array.from(sheet.attributes).find(attribute => {
        return attribute.localName === 'id' && attribute.namespaceURI?.endsWith('/relationships');
      })?.value;
      const link = id ? findRelationship('worksheet', id) : undefined;
      if (!link) continue;

      const rows = readRows(await readXml(readPart, partPath(workbookPath, link.getAttribute('Target'))), sharedStrings);
      const header = findHeader(rows);
      if (header) return readParticipantsFromRows(rows, header);
      if (!fallback.length && rows.length) {
        let nameColumn = Infinity;
        for (const row of rows) {
          for (const [column, value] of row) {
            if (isParticipantName(value)) nameColumn = Math.min(nameColumn, column);
          }
        }
        fallback = readParticipantsFromRows(rows, { nameColumn });
      }
    }
    return fallback;
  }

  async function readNames(blob) {
    return (await readParticipants(blob)).map(participant => participant.name);
  }

  globalThis.RosterXlsx = { readNames, readParticipants };
})();
