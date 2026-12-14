import './standalone.css';
import {mount} from './main';

const container=document.querySelector<HTMLElement>('[data-scuba-overlay]')!;
mount(container,{language:new URLSearchParams(location.search).get('lang')==='bg'?'bg':'en'});
