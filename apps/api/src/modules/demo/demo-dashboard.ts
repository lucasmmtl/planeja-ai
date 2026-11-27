import type { DemoDashboard } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import type { Database } from '../../db/client';
import { queryRows } from '../../db/query';

const round1 = (value: number) => Math.round(value * 10) / 10;
const pct = (present: number, total: number) => (total > 0 ? round1((present / total) * 100) : null);

type Rows<T> = (T & Record<string, unknown>)[];

/**
 * Monta o painel a partir do banco. Consultas simples e independentes, executadas
 * em paralelo; a agregação final (médias, pendências) é feita aqui, de forma determinística.
 */
export async function loadDashboard(db: Database): Promise<DemoDashboard> {
  const [todayRows, schools, classes, students, attendance, lessons, assessments, scores, events, trend] =
    await Promise.all([
      queryRows<{ today: string }>(db, sql`select current_date::text as today`),
      queryRows<{
        id: string;
        name: string;
        city: string | null;
        state: string | null;
        network: DemoDashboard['schools'][number]['network'];
        method: DemoDashboard['schools'][number]['gradingMethod'];
        passing_grade: number | null;
        min_attendance_pct: number | null;
      }>(db, sql`
        select s.id, s.name, s.city, s.state, s.network,
               gp.method, gp.passing_grade::float8, gp.min_attendance_pct::float8
        from schools s
        left join grading_policies gp
          on gp.school_id = s.id and gp.school_year = extract(year from current_date)::int
        where s.deleted_at is null
        order by s.name
      `),
      queryRows<{
        id: string;
        name: string;
        school_id: string;
        school_name: string;
        grade_level: string | null;
        shift: DemoDashboard['classes'][number]['shift'];
        subjects: string[] | null;
        student_count: number;
        lessons_taught: number;
      }>(db, sql`
        select c.id, c.name, c.school_id, s.name as school_name, c.grade_level, c.shift,
               (select array_agg(distinct sb.name order by sb.name)
                  from teaching_assignments ta join subjects sb on sb.id = ta.subject_id
                 where ta.class_id = c.id) as subjects,
               (select count(*)::int from enrollments e
                 where e.class_id = c.id and e.status = 'active') as student_count,
               (select count(*)::int from lessons l
                  join teaching_assignments ta on ta.id = l.teaching_assignment_id
                 where ta.class_id = c.id and l.status = 'taught') as lessons_taught
        from classes c
        join schools s on s.id = c.school_id
        where c.deleted_at is null
        order by s.name, c.name
      `),
      queryRows<{
        id: string;
        full_name: string;
        registration_code: string | null;
        class_id: string;
        class_name: string;
        school_id: string;
        school_name: string;
      }>(db, sql`
        select st.id, st.full_name, st.registration_code, c.id as class_id, c.name as class_name,
               s.id as school_id, s.name as school_name
        from enrollments e
        join students st on st.id = e.student_id and st.deleted_at is null
        join classes c on c.id = e.class_id and c.deleted_at is null
        join schools s on s.id = c.school_id
        where e.status = 'active'
        order by s.name, c.name, st.full_name
      `),
      queryRows<{ student_id: string; class_id: string; records: number; absences: number }>(db, sql`
        select a.student_id, ta.class_id, count(*)::int as records,
               count(*) filter (where a.status = 'absent')::int as absences
        from attendances a
        join lessons l on l.id = a.lesson_id
        join teaching_assignments ta on ta.id = l.teaching_assignment_id
        group by a.student_id, ta.class_id
      `),
      queryRows<{
        id: string;
        class_id: string;
        class_name: string;
        school_name: string;
        subject: string;
        teacher: string;
        starts_at: string | null;
        ends_at: string | null;
        status: DemoDashboard['todayLessons'][number]['status'];
      }>(db, sql`
        select l.id, c.id as class_id, c.name as class_name, s.name as school_name,
               sb.name as subject, p.full_name as teacher,
               to_char(cs.starts_at, 'HH24:MI') as starts_at,
               to_char(cs.ends_at, 'HH24:MI') as ends_at, l.status
        from lessons l
        join teaching_assignments ta on ta.id = l.teaching_assignment_id
        join classes c on c.id = ta.class_id
        join schools s on s.id = c.school_id
        join subjects sb on sb.id = ta.subject_id
        join profiles p on p.id = ta.teacher_id
        left join class_schedule_slots cs on cs.id = l.slot_id
        where l.lesson_date = current_date
        order by cs.starts_at nulls last, c.name
      `),
      queryRows<{
        id: string;
        title: string;
        type: DemoDashboard['assessments'][number]['type'];
        class_id: string;
        class_name: string;
        subject: string;
        term_name: string;
        assessment_date: string | null;
        assessment_time: string | null;
        weight: number;
        max_score: number;
      }>(db, sql`
        select a.id, a.title, a.type, c.id as class_id, c.name as class_name, sb.name as subject,
               t.name as term_name, a.assessment_date::text, to_char(a.assessment_time, 'HH24:MI') as assessment_time,
               a.weight::float8, a.max_score::float8
        from assessments a
        join teaching_assignments ta on ta.id = a.teaching_assignment_id
        join classes c on c.id = ta.class_id
        join subjects sb on sb.id = ta.subject_id
        join academic_terms t on t.id = a.term_id
        order by a.assessment_date nulls last, a.assessment_time nulls last, a.title
      `),
      queryRows<{ assessment_id: string; student_id: string; score: number }>(db, sql`
        select g.assessment_id, g.student_id, g.score::float8 from grades g
      `),
      queryRows<{
        id: string;
        event_date: string;
        type: DemoDashboard['events'][number]['type'];
        description: string;
        school_name: string;
      }>(db, sql`
        select e.id, e.event_date::text, e.type, e.description, s.name as school_name
        from school_calendar_events e
        join schools s on s.id = e.school_id
        where e.event_date >= current_date
        order by e.event_date
        limit 20
      `),
      queryRows<{ lesson_date: string; school_id: string; records: number; absences: number }>(db, sql`
        select l.lesson_date::text, c.school_id, count(*)::int as records,
               count(*) filter (where a.status = 'absent')::int as absences
        from attendances a
        join lessons l on l.id = a.lesson_id
        join teaching_assignments ta on ta.id = l.teaching_assignment_id
        join classes c on c.id = ta.class_id
        where l.lesson_date >= current_date - 30
        group by l.lesson_date, c.school_id
        order by l.lesson_date
      `),
    ]);

  const attendanceByKey = new Map(
    (attendance as Rows<{ student_id: string; class_id: string; records: number; absences: number }>).map(
      (row) => [`${row.class_id}:${row.student_id}`, row],
    ),
  );

  const classAttendance = new Map<string, { records: number; absences: number }>();
  for (const row of attendance) {
    const entry = classAttendance.get(row.class_id) ?? { records: 0, absences: 0 };
    entry.records += row.records;
    entry.absences += row.absences;
    classAttendance.set(row.class_id, entry);
  }

  const studentsPerClass = new Map<string, string[]>();
  for (const student of students) {
    const list = studentsPerClass.get(student.class_id) ?? [];
    list.push(student.id);
    studentsPerClass.set(student.class_id, list);
  }

  const scoresByAssessment = new Map<string, { studentId: string; score: number }[]>();
  for (const row of scores) {
    const list = scoresByAssessment.get(row.assessment_id) ?? [];
    list.push({ studentId: row.student_id, score: row.score });
    scoresByAssessment.set(row.assessment_id, list);
  }

  const assessmentList: DemoDashboard['assessments'] = assessments.map((a) => {
    const enrolled = new Set(studentsPerClass.get(a.class_id) ?? []);
    const classScores = (scoresByAssessment.get(a.id) ?? []).filter((s) => enrolled.has(s.studentId));
    const sum = classScores.reduce((acc, s) => acc + s.score, 0);
    return {
      id: a.id,
      title: a.title,
      type: a.type,
      classId: a.class_id,
      className: a.class_name,
      subject: a.subject,
      termName: a.term_name,
      date: a.assessment_date,
      time: a.assessment_time,
      weight: a.weight,
      maxScore: a.max_score,
      studentCount: enrolled.size,
      gradedCount: classScores.length,
      average: classScores.length > 0 ? round1(sum / classScores.length) : null,
      scores: classScores,
    };
  });

  const studentList: DemoDashboard['students'] = students.map((st) => {
    const att = attendanceByKey.get(`${st.class_id}:${st.id}`);
    const records = att?.records ?? 0;
    const absences = att?.absences ?? 0;

    // Média ponderada normalizada para 0–10: Σ(nota/máx × 10 × peso) / Σpeso.
    let weighted = 0;
    let weights = 0;
    let graded = 0;
    let pending = 0;
    for (const a of assessmentList) {
      if (a.classId !== st.class_id) continue;
      const score = a.scores.find((s) => s.studentId === st.id);
      if (!score) {
        pending += 1;
        continue;
      }
      graded += 1;
      weighted += (score.score / a.maxScore) * 10 * a.weight;
      weights += a.weight;
    }

    return {
      id: st.id,
      fullName: st.full_name,
      registrationCode: st.registration_code,
      classId: st.class_id,
      className: st.class_name,
      schoolId: st.school_id,
      schoolName: st.school_name,
      attendanceRecords: records,
      absences,
      attendancePct: pct(records - absences, records),
      average: weights > 0 ? round1(weighted / weights) : null,
      gradedCount: graded,
      pendingGrades: pending,
    };
  });

  return {
    today: todayRows[0]?.today ?? new Date().toISOString().slice(0, 10),
    schools: schools.map((s) => ({
      id: s.id,
      name: s.name,
      city: s.city,
      state: s.state,
      network: s.network,
      gradingMethod: s.method,
      passingGrade: s.passing_grade,
      minAttendancePct: s.min_attendance_pct,
    })),
    classes: classes.map((c) => {
      const att = classAttendance.get(c.id);
      return {
        id: c.id,
        name: c.name,
        schoolId: c.school_id,
        schoolName: c.school_name,
        gradeLevel: c.grade_level,
        shift: c.shift,
        subjects: c.subjects ?? [],
        studentCount: c.student_count,
        lessonsTaught: c.lessons_taught,
        attendancePct: att ? pct(att.records - att.absences, att.records) : null,
      };
    }),
    students: studentList,
    todayLessons: lessons.map((l) => ({
      id: l.id,
      classId: l.class_id,
      className: l.class_name,
      schoolName: l.school_name,
      subject: l.subject,
      teacher: l.teacher,
      startsAt: l.starts_at,
      endsAt: l.ends_at,
      status: l.status,
    })),
    assessments: assessmentList,
    events: events.map((e) => ({
      id: e.id,
      date: e.event_date,
      type: e.type,
      description: e.description,
      schoolName: e.school_name,
    })),
    attendanceTrend: trend.map((t) => ({
      date: t.lesson_date,
      schoolId: t.school_id,
      records: t.records,
      absences: t.absences,
      pct: pct(t.records - t.absences, t.records) ?? 0,
    })),
  };
}
