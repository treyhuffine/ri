import { browserFixture } from './browser-fixture';

/**
 * The phone's + sheet and the real launcher, picker and editor, with synthetic
 * agents and a recorded start (`window.started`) in place of the server.
 *
 *   ?voice=<voice model id>  &autoSend=0: what the person chose for speaking
 *   ?realStart: starts go to the Home, so a test can answer or refuse them
 *   ?home=<id>: drafts belong to a Home and its person, as they do in the app
 */
const MODULES: Record<string, string> = {
  '@/lib/navigation': `export const useRouter=()=>({push:()=>{},replace:()=>{}});export const usePathname=()=>'/';export const useSearchParams=()=>new URLSearchParams();`,
  'contexts/dashboard-context': `
    import {useSyncExternalStore} from 'react';
    let open=true;const listeners=new Set();
    const set=(v)=>{open=v;listeners.forEach(l=>l());};
    const sub=(l)=>{listeners.add(l);return()=>listeners.delete(l);};
    export const useDashboard=()=>({mobileCreateOpen:useSyncExternalStore(sub,()=>open),setMobileCreateOpen:set,openNote:()=>{},openTask:()=>{},setQuickCaptureOpen:()=>{}});
    export const useOptionalDashboard=()=>null;`,
  'contexts/work-context': `export const useWorkNavigation=()=>({openExecution:(id)=>{window.opened=id;}});export const useOptionalWorkNavigation=()=>null;export const useOptionalWorkActivity=()=>null;`,
  'hooks/use-workspaces': `
    const agents=[
      {id:'roast',name:'Roast lab',emoji:'🔥',attachments:[],areaId:null,isGit:true,cwd:'/tmp/roast',baseBranch:'main'},
      {id:'home',name:'Household',emoji:'🏠',attachments:[],areaId:null,isGit:false,cwd:'/tmp/home',baseBranch:null},
    ];
    const idle={mutate:()=>{},isPending:false};
    const many=Array.from({length:40},(_,i)=>({...agents[1],id:'agent-'+i,name:'Agent '+String(i+1).padStart(2,'0')}));
    export const useWorkspaces=()=>({data:new URLSearchParams(location.search).has('manyAgents')?[...agents,...many]:agents});export const useWorkspace=id=>({data:agents.find(a=>a.id===id)});export const useRunOn=()=>({data:location.search.includes('devices')?{defaultId:'mini',choices:[{deviceId:'mini',name:'Mac Mini',isHome:true,ready:true,connected:true},{deviceId:'laptop',name:'MacBook',isHome:false,ready:true,connected:true}]}:undefined});export const useSetDefaultDevice=()=>idle;
    export const useWorkspacePRs=()=>({data:[]});export const useWorkspaceIssues=()=>({data:[]});export const useWorkspaceBranches=()=>({data:['main','staging',...Array.from({length:35},(_,i)=>'branch-'+i)],isLoading:false});
    export const useSetUpAgent=()=>idle;export const useSetupPlan=()=>({data:undefined});
    export const useMentionAgents=enabled=>enabled && !new URLSearchParams(location.search).has('noAgents') ? agents.map(a=>({kind:'agent',id:a.id,name:a.name,slug:a.id,purpose:'Helps with '+a.name,picture:{image:null,emoji:a.emoji}})) : [];`,
  'hooks/use-devices': `export const useRunsOnSeveralDevices=()=>location.search.includes('devices');`,
  'hooks/use-reference-folders': `export const useReferenceFolders=()=>({data:[]});export const useLoadReferenceTree=()=>async()=>[];`,
  'hooks/use-harness-models': `
    const models={claude:[{id:'opus',label:location.search.includes('longModel')?'A model with a very long display name':'Opus',supportedEfforts:['low','medium','high','max'],supportsUltracode:true}],codex:Array.from({length:32},(_,i)=>({id:i===0?'gpt-test':'gpt-'+i,label:i===0?'Test model':'Model '+String(i+1).padStart(2,'0'),supportedEfforts:['low','medium','high','xhigh']}))};
    export const useRefreshHarnessModels=()=>({isPending:false,mutate(){}}); export const harnessModelsQueryOptions=(harness,options={})=>({queryKey:["fixture-models",harness,options.catalog],enabled:options.enabled,queryFn:async()=>{const result=useHarnessModels(harness,options);return {...result.data,models:result.models,enabledModelIds:result.data?.enabledModelIds??result.models.map(row=>row.id)}}}); export const useHarnessModels=h=>({models:models[h]??[],data:{defaultModel:h==='claude'?'opus':'gpt-test'},isLoading:false,isError:false});`,
  'hooks/use-harness-connection': `
    const connected=h=>h==='claude'||h==='codex';
    export const useHarnessConnection=h=>({connection:{connected:connected(h)}});
    export const useHarnessConnections=hs=>hs.map(h=>({harness:h,connection:{connected:connected(h)}}));
    export const useRecheckHarnessConnection=()=>({isPending:false,mutate:()=>{}});`,
  'hooks/use-harnesses': `export const useSaveHarnessModels=()=>({mutateAsync:async()=>{}});`,
  'hooks/use-user-state': `
    const params=new URLSearchParams(location.search);
    const state={defaultHarness:'claude',defaultModel:'opus',voiceModel:params.get('voice'),voiceAutoSend:params.get('autoSend')!=='0'};
    export const useUserState=()=>({data:state});export const useUpdateUserState=()=>({mutate:()=>{},isPending:false});`,
  'hooks/use-default-selection': `export const useDefaultSelection=()=>({harness:'claude',model:'opus',variant:null,...(location.search.includes('ultracodeDefault')?{effort:'max',ultracode:true}:{effort:null,ultracode:false})});export const useSetDefaultSelection=()=>({mutate:()=>{},isPending:false});`,
  'hooks/use-notes': `export const useCreateNote=()=>({mutate:()=>{}});`,
  'hooks/use-tasks': `export const useCreateTask=()=>({mutate:()=>{}});`,
  'hooks/use-start-skill': `export const useStartSkill=()=>({start:()=>{},isPending:false});`,
  'dashboard/area-create-modal': `export const AreaCreateModal=()=>null;`,
  'use-launch-sources': `
    export const useLaunchSuggestions=()=>[];
    const group={id:'task',kind:'task',label:'Your tasks',items:[{kind:'task',key:'t1',title:'Chart roast curves'},...(location.search.includes('realStart')?[{kind:'pr',key:'7',number:7,title:'Smoother curves',ref:'curves'}]:[])],isLoading:false,isFetching:false,error:null};
    export const useLaunchSources=()=>({groups:[location.search.includes('manySources')?{...group,items:[...group.items,...Array.from({length:35},(_,i)=>({kind:'task',key:'extra-'+i,title:'Example task '+i}))]}:group],integrationSources:[],supportedSources:[]});`,
  // The ending keeps the real one out of this stand-in's way.
  'executions/start-execution': `
    import {startExecution as real} from './src/lib/executions/start-execution.ts';
    export {sayItDidNotGo} from './src/lib/executions/start-execution.ts';
    export const startExecution=(qc,input)=>{
      window.started=input;(window.starts??=[]).push(input);
      return location.search.includes('realStart')?real(qc,input):{sessionId:'chat-1',done:Promise.resolve(true)};
    };`,
};

/** `first` is code that runs before the page is drawn, such as an import of `fake-voice`. */
export const newChatFixture = (first = '') => browserFixture(`
    ${first}
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
    import {TipProvider} from './src/components/ui/tip';
    import {MobileCreateSheet} from './src/components/mobile/mobile-create-sheet';
    import {LaunchModal} from './src/components/workspaces/launcher/launch-modal';
    import {openLauncher} from './src/components/workspaces/launcher/launcher-store';
    import {Toaster} from './src/components/system/toast';
    import {ArtifactPreviewProvider} from './src/components/chat-ui/artifacts/artifact-preview-provider';
    const home=new URLSearchParams(location.search).get('home');
    if(home)Object.assign(document.documentElement.dataset,{riBoundHome:home,riBoundViewer:'viewer-1'});
    document.documentElement.classList.add('dark');window.openLauncher=openLauncher;
    localStorage.setItem('ri.client.apiTransport','http');
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
    createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><TipProvider><main className="h-dvh"/><ArtifactPreviewProvider><MobileCreateSheet/><LaunchModal/></ArtifactPreviewProvider><Toaster/></TipProvider></QueryClientProvider>);
  `, [{ name: 'new-chat-fixture', setup(b) {
    // Each key is the tail of the import it replaces: `@/hooks/use-tasks`,
    // or `./model-controls` from inside the launcher.
    for (const [name, contents] of Object.entries(MODULES)) {
      b.onResolve({ filter: new RegExp(`(^|/)${name}$`) }, () => ({ path: name, namespace: 'new-chat' }));
      b.onLoad({ filter: new RegExp(`^${name}$`), namespace: 'new-chat' }, () => ({ contents, loader: 'tsx', resolveDir: process.cwd() }));
    }
  } }], { css: true });
