import { browserFixture } from './browser-fixture';
import type { calendarRange, calendarMeeting, calendarRead, calendarWorkRange } from './calendar-data';
import type { CalendarRangeResult } from '@/lib/calendar/types';
import type { WorkRange } from '@/lib/work/types';

interface CalendarTestControl {
  requests: { start: string; days: number; fresh?: string }[];
  workRequests: { start: string; days: number }[];
  saves: { start: string; days: number }[];
  pending: { start: string; days: number }[];
  mode: string;
  workMode: string;
  seed(start: string, days: number, result: CalendarRangeResult, updatedAt?: number): void;
  seedWork(start: string, days: number, result: WorkRange): void;
  resolve(start: string, days: number, result: CalendarRangeResult): void;
  fail(start: string, days: number): void;
  resolveWork(start: string, days: number): void;
  range: typeof calendarRange;
  meeting: typeof calendarMeeting;
  read: typeof calendarRead;
  workRange: typeof calendarWorkRange;
}

declare global { interface Window { calendarTest: CalendarTestControl } }

/** Real calendar components, query hooks and cache. Only the network and unrelated dashboard services are synthetic. */
export function calendarBrowserFixture() {
  return browserFixture(`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {TipProvider} from '@/components/ui/tip';
    import {CalendarModal} from '@/components/calendar/calendar-modal';
    import {CalendarPanel} from '@/components/calendar/calendar-panel';
    import {openCalendarModal} from '@/lib/client/calendar-modal';
    import {calendarRange,calendarMeeting,calendarRead,calendarWorkRange} from '@/test/fixtures/calendar-data';
    import {retainCalendarRead} from '@/lib/calendar/cached-range';
    import {todayLocalDate} from '@/lib/deck/date';
    import {calendarTest} from '@/lib/trpc/client';
    const params=new URLSearchParams(location.search);
    document.documentElement.classList.toggle('dark',params.get('theme')==='dark');
    const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
    window.calendarTest=calendarTest;
    calendarTest.seed=(start,days,result,updatedAt=Date.parse(result.asOf))=>{retainCalendarRead(client,start,days,result);client.setQueryData(['calendar',start,days],result,{updatedAt})};
    calendarTest.seedWork=(start,days,result)=>client.setQueryData(['work',start,days],result);
    calendarTest.range=calendarRange;calendarTest.meeting=calendarMeeting;calendarTest.read=calendarRead;calendarTest.workRange=calendarWorkRange;
    const date=params.get('view')==='day'?'2026-10-05':todayLocalDate();
    if(params.get('state')==='checking')calendarTest.seed(date,1,calendarRange(date,1,[calendarMeeting(date,'Calendar fixture meeting',{id:'fixture-'+date})],90_000));
    openCalendarModal(params.get('view')==='day'?{view:'day',date}:{});
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TipProvider>
      {params.has('panel')?<div className="bg-background text-foreground" style={{height:'100dvh'}}><CalendarPanel/></div>:<><button onClick={()=>openCalendarModal()}>Open calendar</button><CalendarModal/></>}
    </TipProvider></QueryClientProvider>);
  `, [{
    name: 'calendar-network',
    setup(build) {
      build.onResolve({ filter: /^@\/(?:lib\/trpc\/client|contexts\/dashboard-context|hooks\/use-tasks|lib\/client\/active-view)$/ },
        (args) => ({ path: args.path, namespace: 'calendar-network' }));
      build.onLoad({ filter: /.*/, namespace: 'calendar-network' }, () => ({
        loader: 'js', resolveDir: process.cwd(), contents: `
          import {calendarRange,calendarMeeting,calendarRead,calendarWorkRange} from '@/test/fixtures/calendar-data';
          const params=new URLSearchParams(location.search);
          export const calendarTest={requests:[],workRequests:[],saves:[],pending:[],workPending:[],mode:params.get('state')??'ready',workMode:params.get('work')??'ready'};
          function response(start,days,state='ready'){
            const events=state==='no-calendar'?[]:[calendarMeeting(start,'Calendar fixture meeting',{id:'fixture-'+start})];
            if(state==='ready-more')events.push(calendarMeeting(start,'Newly fetched meeting',{id:'new-'+start,start:start+'T13:00:00',end:start+'T13:30:00'}));
            const result=calendarRange(start,days,events);
            if(state==='provider-error'||state==='partial'){
              result.status=state==='provider-error'?'error':'degraded';
              result.coverage.calendars.forEach(read=>{read.status=state==='provider-error'?'error':'partial';read.events=[]});
              result.days.forEach(day=>{day.complete=false;day.eventsComplete=false;day.events=[];day.allDay=[];day.gaps=[]});
            }
            if(state==='no-calendar'){result.status='no_providers';result.coverage.calendars=[]}
            return result;
          }
          function request({query}){
            const start=query.start,days=Number(query.days);
            calendarTest.requests.push({start,days,fresh:query.fresh});
            if(['loading','checking','held'].includes(calendarTest.mode))return new Promise((resolve,reject)=>calendarTest.pending.push({start,days,resolve,reject}));
            if(calendarTest.mode==='transport-error')return Promise.reject(new Error('offline'));
            return Promise.resolve(response(start,days,calendarTest.mode));
          }
          calendarTest.resolve=(start,days,result)=>{
            const pending=calendarTest.pending.filter(read=>read.start===start&&read.days===days);
            calendarTest.pending=calendarTest.pending.filter(read=>!pending.includes(read));
            pending.forEach(read=>read.resolve(result));
          };
          calendarTest.fail=(start,days)=>{
            const pending=calendarTest.pending.filter(read=>read.start===start&&read.days===days);
            calendarTest.pending=calendarTest.pending.filter(read=>!pending.includes(read));
            pending.forEach(read=>read.reject(new Error('offline')));
          };
          calendarTest.resolveWork=(start,days)=>{
            const pending=calendarTest.workPending.filter(read=>read.start===start&&read.days===days);
            calendarTest.workPending=calendarTest.workPending.filter(read=>!pending.includes(read));
            pending.forEach(read=>read.resolve(calendarWorkRange(start,days)));
          };
          window.addEventListener('calendar-test-state',({detail})=>{
            calendarTest.mode=detail;
            const pending=calendarTest.pending.splice(0);
            pending.forEach(read=>detail==='transport-error'?read.reject(new Error('offline')):read.resolve(response(read.start,read.days,detail)));
          });
          export const trpcClient={calendar:{list:{query:request}},work:{
            range:{query:({start,days})=>{
              calendarTest.workRequests.push({start,days});
              return calendarTest.workMode==='held'?new Promise((resolve,reject)=>calendarTest.workPending.push({start,days,resolve,reject})):Promise.resolve(calendarWorkRange(start,days));
            }},
            saveReport:{mutate:async(input)=>{calendarTest.saves.push(input);return {id:'saved-note'}}}
          }};
          export const useDashboard=()=>({activeView:{type:'home'},openTask(){},openNote(){},closeAllSlideouts(){}});
          export const viewKey=()=> 'home';
          export const useTasks=()=>({data:[{id:'deadline',title:'Calendar fixture deadline',hardDeadline:'2026-10-05'}]});
        `,
      }));
    },
  }], { css: true });
}
