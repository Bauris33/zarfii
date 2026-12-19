(function(){
  var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.zarfOpenReset=function(env){if(!env)return;env.classList.remove('zopen');[].slice.call(env.querySelectorAll('.z-pocket,.z-letter')).forEach(function(e){e.parentNode.removeChild(e);});env.__zo=0;};
  window.zarfOpenAnim=function(env,o,done){
    if(reduce||!env){done();return;}
    if(env.__zo)return;env.__zo=1;o=o||{};
    var letter=document.createElement('span');letter.className='z-letter';letter.setAttribute('aria-hidden','true');
    if(o.bg)letter.style.background=o.bg;if(o.color)letter.style.color=o.color;if(o.font)letter.style.fontFamily=o.font;letter.textContent=o.text||'';
    var pocket=document.createElement('span');pocket.className='z-pocket';pocket.setAttribute('aria-hidden','true');
    env.insertBefore(pocket,env.firstChild);env.insertBefore(letter,pocket);
    env.classList.add('zopen');
    setTimeout(function(){done();zarfOpenReset(env);},1250);
  };
})();
