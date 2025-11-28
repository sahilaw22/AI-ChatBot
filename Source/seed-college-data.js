// seed-college-data.js - Seed timetables, exams, and files for testing
require('dotenv').config();
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'gcet.sqlite3');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const db = new sqlite3.Database(DB_PATH);

function nowIso() { return new Date().toISOString(); }

async function run() {
  console.log('Seeding college data...');

  // Timetables
  const timetable = {
    branch: 'CSE',
    semester: 3,
    batch: '2025',
    schedule: [
      { day: 'Monday', periods: [ { time: '09:00 - 10:00', subject: 'Web Technology', room: 'B201' }, { time: '10:00 - 11:00', subject: 'DSA', room: 'B202' } ] },
      { day: 'Tuesday', periods: [ { time: '09:00 - 10:00', subject: 'Operating Systems', room: 'C101' } ] },
      { day: 'Wednesday', periods: [ { time: '11:00 - 12:00', subject: 'Maths-III', room: 'A102' } ] }
    ]
  };

  // Additional timetables for other branches/semesters
  const moreTimetables = [
    {
      branch: 'ECE', semester: 2, batch: '2025', schedule: [ { day: 'Monday', periods: [ { time: '10:00 - 11:00', subject: 'Analog Circuits', room: 'E201' } ] } ]
    },
    {
      branch: 'ME', semester: 4, batch: '2024', schedule: [ { day: 'Thursday', periods: [ { time: '09:00 - 11:00', subject: 'Thermodynamics', room: 'M101' } ] } ]
    }
  ];

  // Exams
  const exams = {
    branch: 'CSE',
    semester: 3,
    batch: '2025',
    exams: [
      { subject: 'Web Technology', date: new Date(Date.now() + 7 * 86400000).toISOString(), venue: 'Main Hall' },
      { subject: 'DSA', date: new Date(Date.now() + 14 * 86400000).toISOString(), venue: 'Seminar Room' }
    ]
  };

  const moreExams = [
    { branch: 'ECE', semester: 2, batch: '2025', exams: [ { subject: 'Analog Circuits', date: new Date(Date.now() + 10 * 86400000).toISOString(), venue: 'E-Block Hall' } ] },
    { branch: 'ME', semester: 4, batch: '2024', exams: [ { subject: 'Thermodynamics', date: new Date(Date.now() + 21 * 86400000).toISOString(), venue: 'M-Block Hall' } ] }
  ];

  // Files: use files placed in uploads
  const sampleFiles = [
    {
      filename: 'course_webtech_sem1.txt',
      original_name: 'WebTechnology_Unit1.txt',
      file_url: '/uploads/course_webtech_sem1.txt',
      semester: 1
    },
    {
      filename: 'dsa_notes_sem3.txt',
      original_name: 'DSA_Sem3_Notes.txt',
      file_url: '/uploads/dsa_notes_sem3.txt',
      semester: 3
    },
    {
      filename: 'course_webtech_sem1.txt',
      original_name: 'WebTechnology_Unit1.txt',
      file_url: '/uploads/course_webtech_sem1.txt',
      semester: 1
    },
    {
      filename: 'ece_analog_sem2.txt',
      original_name: 'ECE_Analog_Sem2.txt',
      file_url: '/uploads/ece_analog_sem2.txt',
      semester: 2
    },
    {
      filename: '1762361266182-sample-upload.txt',
      original_name: 'sample-upload.txt',
      file_url: '/uploads/1762361266182-sample-upload.txt',
      semester: null
    }
  ];

  db.serialize(() => {
    // Insert timetable(s)
    db.run('DELETE FROM timetables', (e) => { if (e) console.error('Error clearing timetables', e); });
    const tstmt = db.prepare('INSERT INTO timetables (branch, semester, batch, payload) VALUES (?, ?, ?, ?)');
    tstmt.run(timetable.branch, timetable.semester, timetable.batch, JSON.stringify(timetable), (err) => {
      if (err) console.error('Error inserting timetable', err); else console.log('Inserted timetable');
    });
    moreTimetables.forEach(mt => {
      tstmt.run(mt.branch, mt.semester, mt.batch, JSON.stringify(mt), (err) => {
        if (err) console.error('Error inserting timetable', err); else console.log('Inserted timetable for', mt.branch, 'Sem', mt.semester);
      });
    });
    tstmt.finalize();

    // Insert exams
    db.run('DELETE FROM exams', (e) => { if (e) console.error('Error clearing exams', e); });
    const estmt = db.prepare('INSERT INTO exams (branch, semester, batch, payload) VALUES (?, ?, ?, ?)');
    estmt.run(exams.branch, exams.semester, exams.batch, JSON.stringify(exams), (err) => {
      if (err) console.error('Error inserting exams', err); else console.log('Inserted exams');
    });
    moreExams.forEach(mx => {
      estmt.run(mx.branch, mx.semester, mx.batch, JSON.stringify(mx), (err) => {
        if (err) console.error('Error inserting exams', err); else console.log('Inserted exams for', mx.branch, 'Sem', mx.semester);
      });
    });
    estmt.finalize();

    // Insert files
    db.run('DELETE FROM files', (e) => { if (e) console.error('Error clearing files', e); });
    const fstmt = db.prepare('INSERT INTO files (filename, original_name, file_url, semester, uploaded_at) VALUES (?, ?, ?, ?, ?)');

    sampleFiles.forEach(f => {
      // Ensure the file exists in the uploads directory
      const filePath = path.join(UPLOAD_DIR, f.filename);
      if (!fs.existsSync(filePath)) {
        console.warn('Warning: file not found in uploads:', filePath);
      }
      fstmt.run(f.filename, f.original_name, f.file_url, f.semester, nowIso(), (err) => {
        if (err) console.error('Error inserting file', f.filename, err); else console.log('Inserted file record:', f.original_name);
      });
    });

    fstmt.finalize(() => {
      console.log('Seeding completed.');
      db.close();
    });
  });
}

run();
